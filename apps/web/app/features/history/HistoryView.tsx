import { BEFORE_RESTORE_LABEL, ReadOnlyProjectError, type ProjectHistory, type VersionInfo } from '@core/application';
import type { FileChange } from '@core/domain';
import { DiffView } from '@lib/editor';
import { formatBytes, useT } from '@lib/i18n';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  cn,
} from '@lib/ui';
import { ArrowLeft, CircleAlert, CircleCheck, Columns2, FileImage, Pencil, RotateCcw, Tag, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  HistoryBrowser,
  MAX_VERSION_NAME_LENGTH,
  PAGE_SIZE,
  afterPath,
  beforePath,
  changeKey,
  cleanName,
  samePoint,
  type BrowserState,
  type Compare,
  type FileView,
  type LiveFiles,
  type Point,
} from './browser';
import { formatTime, formatWhen, groupByDay } from './dates';

export interface HistoryViewProps {
  history: ProjectHistory;
  /** The project as it is now: the document of the session. */
  document: LiveFiles;
  /** A viewer browses and compares; nothing that names or restores is shown. */
  readOnly: boolean;
  onClose(): void;
  /** The clock that says which day is today. */
  now?: () => number;
  /** The time zone of days and times; the browser's by default. Stories fix it. */
  timeZone?: string;
  /** What is selected when the view opens (stories). By default nothing: opening reads no version. */
  initial?: { select: Point; compare?: Compare; file?: string };
}

const ITEM = 'data-history-item';

function useVersions(history: ProjectHistory): readonly VersionInfo[] {
  const subscribe = useCallback((onChange: () => void) => history.onChange(onChange), [history]);
  return useSyncExternalStore(subscribe, () => history.list());
}

function diffLanguage(path: string): 'latex' | 'bibtex' | 'plain' {
  if (/\.bib$/i.test(path)) return 'bibtex';
  if (/\.(tex|sty|cls|ltx|dtx|bbx|cbx)$/i.test(path)) return 'latex';
  return 'plain';
}

/** Moves the focus among the items of a roving list (one tab stop; arrows, Home and End move). */
function onRovingKey(e: KeyboardEvent<HTMLElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(`[${ITEM}]`)];
  const at = items.findIndex((el) => el === e.target);
  if (at < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.min(items.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
  items[next]?.focus();
}

/** Keeps exactly one item of a roving list in the tab order: the focused one, else the current one, else the first. */
function useRovingTabStop(container: RefObject<HTMLElement | null>, deps: readonly unknown[]): void {
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const sync = () => {
      const items = [...root.querySelectorAll<HTMLElement>(`[${ITEM}]`)];
      const focused = items.find((el) => el === root.ownerDocument.activeElement);
      const stop = focused ?? items.find((el) => el.getAttribute('aria-current') === 'true') ?? items[0];
      for (const el of items) el.tabIndex = el === stop ? 0 : -1;
    };
    sync();
    root.addEventListener('focusin', sync);
    return () => root.removeEventListener('focusin', sync);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run when the items change
  }, deps);
}

/**
 * The project's history, in place of the editor and the PDF: the versions by
 * day (newest first, the project as it is now at the top), what changed in the
 * selected one, a file's diff, and (for editors) naming and restoring.
 */
export function HistoryView({ history, document, readOnly, onClose, now = Date.now, timeZone, initial }: HistoryViewProps) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const language = i18n.language;
  // It listens to the history and the document only while subscribed (below).
  const browser = useMemo(() => new HistoryBrowser(history, document), [history, document]);
  const state = useSyncExternalStore(browser.subscribe, browser.getState);
  const versions = useVersions(history);
  const [pages, setPages] = useState(1);
  const [mode, setMode] = useState<'unified' | 'side-by-side'>('unified');
  const [naming, setNaming] = useState<{ kind: 'create' } | { kind: 'rename'; version: VersionInfo } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'version'; id: string } | { kind: 'file'; id: string; path: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLUListElement>(null);

  // Stories may open on a selection; the app opens on none, so opening reads no version.
  const initialRef = useRef(initial);
  useEffect(() => {
    const first = initialRef.current;
    if (!first) return;
    browser.select(first.select);
    if (first.compare) browser.compareWith(first.compare);
    if (first.file) browser.selectFile(first.file);
  }, [browser]);

  // The focus goes to the list when the view opens.
  useEffect(() => {
    const root = listRef.current;
    const target = root?.querySelector<HTMLElement>(`[${ITEM}][aria-current="true"]`) ?? root?.querySelector<HTMLElement>(`[${ITEM}]`);
    target?.focus();
  }, []);

  // Paged: 500 versions render as 50 buttons until more are asked for.
  const visible = useMemo(() => versions.slice(0, pages * PAGE_SIZE), [versions, pages]);
  const groups = useMemo(() => groupByDay(visible, now(), language, timeZone), [visible, now, language, timeZone]);
  useRovingTabStop(listRef, [visible, state.selected]);
  useRovingTabStop(filesRef, [state.changes, state.file?.key]);

  const byId = useMemo(() => new Map(versions.map((v) => [v.id, v])), [versions]);
  const nameOf = useCallback((v: VersionInfo): string | null => (v.label === null ? null : v.label === BEFORE_RESTORE_LABEL ? t('history.beforeRestore') : v.label), [t]);

  /** A point in a sentence: "the version of 29 Nov 2026, 11:40". */
  const describe = useCallback(
    (p: Point): string => {
      if (p.kind === 'start') return t('history.point.start');
      if (p.kind === 'now') return t('history.point.now');
      const v = byId.get(p.id);
      if (!v) return t('history.point.start');
      const when = formatWhen(v.at, language, timeZone);
      const name = nameOf(v);
      return name === null ? t('history.point.unnamed', { when }) : t('history.point.named', { name, when });
    },
    [byId, language, nameOf, t, timeZone],
  );
  /** A point as a short column heading: its name, or its day and time. */
  const short = useCallback(
    (p: Point): string => {
      if (p.kind === 'start') return t('history.short.start');
      if (p.kind === 'now') return t('history.short.now');
      const v = byId.get(p.id);
      if (!v) return t('history.short.start');
      const when = formatWhen(v.at, language, timeZone);
      const name = nameOf(v);
      return name === null ? when : `${name} (${when})`;
    },
    [byId, language, nameOf, t, timeZone],
  );

  const act = (run: () => void): boolean => {
    try {
      run();
      return true;
    } catch (error) {
      toast.error(error instanceof ReadOnlyProjectError ? t('history.errors.readOnly') : t('history.errors.other'));
      return false;
    }
  };

  const selectedVersion = state.selected?.kind === 'version' ? (byId.get(state.selected.id) ?? null) : null;

  return (
    <section aria-labelledby="history-heading" data-slot="history" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-2">
        <Button variant="ghost" size="sm" onClick={onClose} data-slot="history-close">
          <ArrowLeft aria-hidden />
          {t('history.close')}
        </Button>
        <h2 id="history-heading" className="text-sm font-semibold">
          {t('history.title')}
        </h2>
        {readOnly ? <p className="ms-2 truncate text-xs text-muted-foreground">{t('history.readOnly')}</p> : null}
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          ref={listRef}
          role="group"
          aria-label={t('history.versions')}
          data-slot="history-list"
          data-count={versions.length}
          onKeyDown={onRovingKey}
          className="flex w-72 shrink-0 flex-col gap-1 overflow-y-auto border-e p-2"
        >
          {readOnly ? null : (
            <Button variant="outline" size="sm" className="mb-1 justify-start" onClick={() => setNaming({ kind: 'create' })} data-slot="history-name-current">
              <Tag aria-hidden />
              {t('history.nameCurrent')}
            </Button>
          )}
          <ul className="flex flex-col">
            <li>
              <VersionButton
                current={state.selected?.kind === 'now'}
                onSelect={() => browser.select({ kind: 'now' })}
                slot="history-now"
                primary={t('history.now')}
                secondary={t('history.nowDetail')}
              />
            </li>
          </ul>
          {versions.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted-foreground" data-slot="history-empty">
              {t('history.empty')}
              {readOnly ? null : ` ${t('history.emptyHint')}`}
            </p>
          ) : null}
          {groups.map((g) => {
            const headingId = `history-day-${g.day}`;
            return (
              <div key={g.day} className="mt-2 flex flex-col">
                <h3 id={headingId} className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                  {g.heading.kind === 'date' ? g.heading.text : g.heading.kind === 'today' ? t('history.today') : t('history.yesterday')}
                </h3>
                <ul aria-labelledby={headingId} className="flex flex-col">
                  {g.versions.map((v) => (
                    <li key={v.id}>
                      <VersionButton
                        current={state.selected?.kind === 'version' && state.selected.id === v.id}
                        onSelect={() => browser.select({ kind: 'version', id: v.id })}
                        slot="history-version"
                        versionId={v.id}
                        label={v.label}
                        time={formatTime(v.at, language, timeZone)}
                        primary={nameOf(v)}
                        secondary={v.author === null ? null : t('history.by', { name: v.author })}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {versions.length > visible.length ? (
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setPages((p) => p + 1)} data-slot="history-more">
              {t('history.showOlder', { count: Math.min(PAGE_SIZE, versions.length - visible.length) })}
            </Button>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-1 flex-col" data-slot="history-detail">
          {state.selected === null ? (
            <p className="m-auto p-6 text-center text-sm text-muted-foreground">{versions.length === 0 ? t('history.emptyDetail') : t('history.selectHint')}</p>
          ) : (
            <Detail
              state={state}
              version={selectedVersion}
              versions={versions}
              readOnly={readOnly}
              mode={mode}
              onMode={setMode}
              describe={describe}
              short={short}
              nameOf={nameOf}
              when={(at) => formatWhen(at, language, timeZone)}
              language={language}
              filesRef={filesRef}
              onCompare={(c) => browser.compareWith(c)}
              onFile={(key) => browser.selectFile(key)}
              onName={(v) => setNaming({ kind: 'rename', version: v })}
              onRemoveName={(v) =>
                act(() => {
                  browser.rename(v.id, null);
                  toast.success(t('history.nameRemoved'));
                })
              }
              onRestore={(id) => setConfirm({ kind: 'version', id })}
              onRestoreFile={(id, path) => setConfirm({ kind: 'file', id, path })}
              onDismiss={() => browser.dismissResult()}
            />
          )}
        </div>
      </div>

      <NameDialog
        state={naming}
        nameOf={nameOf}
        onClose={() => setNaming(null)}
        onSave={(name) => {
          const target = naming;
          if (!target) return;
          const ok = act(() => {
            if (target.kind === 'create') {
              if (name === null) return;
              browser.create(name);
              toast.success(t('history.named', { name }));
            } else {
              browser.rename(target.version.id, name);
              toast.success(name === null ? t('history.nameRemoved') : t('history.named', { name }));
            }
          });
          if (ok) setNaming(null);
        }}
      />

      <AlertDialog open={confirm !== null} onOpenChange={(o) => (o ? null : setConfirm(null))}>
        {confirm ? (
          <AlertDialogContent data-history-confirm={confirm.kind}>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">
                {confirm.kind === 'version' ? t('history.confirm.title') : t('history.confirm.fileTitle', { path: confirm.path })}
              </AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {confirm.kind === 'version'
                  ? t('history.confirm.body', { version: describe({ kind: 'version', id: confirm.id }) })
                  : t('history.confirm.fileBody', { path: confirm.path, version: describe({ kind: 'version', id: confirm.id }) })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-history-action="restore"
                onClick={() => {
                  const c = confirm;
                  setConfirm(null);
                  act(() => {
                    if (c.kind === 'version') browser.restore(c.id);
                    else browser.restoreFile(c.id, c.path);
                  });
                }}
              >
                <RotateCcw aria-hidden />
                {t('history.confirm.action')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </section>
  );
}

function VersionButton({
  current,
  onSelect,
  slot,
  versionId,
  label,
  time,
  primary,
  secondary,
}: {
  current: boolean;
  onSelect(): void;
  slot: string;
  versionId?: string;
  label?: string | null;
  time?: string;
  primary: string | null;
  secondary: string | null;
}) {
  return (
    <button
      type="button"
      {...{ [ITEM]: '' }}
      aria-current={current ? 'true' : undefined}
      data-slot={slot}
      data-version-id={versionId}
      data-label={label ?? undefined}
      onClick={onSelect}
      className={cn(
        'flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50',
        current && 'bg-accent text-accent-foreground hover:bg-accent',
      )}
    >
      <span className="flex w-full min-w-0 items-baseline gap-2">
        {time !== undefined ? <span className="shrink-0 font-medium tabular-nums">{time}</span> : null}
        {primary !== null ? (
          <span className={cn('min-w-0 truncate', time !== undefined ? 'text-foreground' : 'font-medium')} data-slot="history-version-name">
            {primary}
          </span>
        ) : null}
      </span>
      {secondary !== null ? (
        <span className={cn('w-full truncate text-xs', current ? 'text-accent-foreground' : 'text-muted-foreground')} data-slot="history-version-author">
          {/* Written by another person's device: plain text, isolated so its direction cannot reorder what is around it. */}
          <bdi>{secondary}</bdi>
        </span>
      ) : null}
    </button>
  );
}

// Said in words; the colour only groups (the destructive tint is too faint for small text).
const KIND_VARIANT: Record<FileChange['kind'], 'secondary' | 'outline'> = {
  added: 'secondary',
  removed: 'secondary',
  changed: 'outline',
  renamed: 'outline',
};

function Detail({
  state,
  version,
  versions,
  readOnly,
  mode,
  onMode,
  describe,
  short,
  nameOf,
  when,
  language,
  filesRef,
  onCompare,
  onFile,
  onName,
  onRemoveName,
  onRestore,
  onRestoreFile,
  onDismiss,
}: {
  state: BrowserState;
  version: VersionInfo | null;
  versions: readonly VersionInfo[];
  readOnly: boolean;
  mode: 'unified' | 'side-by-side';
  onMode(mode: 'unified' | 'side-by-side'): void;
  describe(p: Point): string;
  short(p: Point): string;
  nameOf(v: VersionInfo): string | null;
  when(at: number): string;
  language: string;
  filesRef: RefObject<HTMLUListElement | null>;
  onCompare(c: Compare): void;
  onFile(key: string): void;
  onName(v: VersionInfo): void;
  onRemoveName(v: VersionInfo): void;
  onRestore(id: string): void;
  onRestoreFile(id: string, path: string): void;
  onDismiss(): void;
}) {
  const t = useT('editor');
  const selected = state.selected;
  if (selected === null) return null;
  const name = version ? nameOf(version) : null;
  const compareValue = state.compare.kind === 'previous' ? 'previous' : state.compare.kind === 'now' ? 'now' : `v:${state.compare.id}`;
  const describeShort = (v: VersionInfo): string => {
    const n = nameOf(v);
    return n === null ? when(v.at) : `${n} (${when(v.at)})`;
  };
  const compareItems = [
    { value: 'previous', label: t('history.compare.previous') },
    ...(selected.kind === 'now' ? [] : [{ value: 'now', label: t('history.short.now') }]),
    ...versions.filter((v) => !(selected.kind === 'version' && selected.id === v.id)).map((v) => ({ value: `v:${v.id}`, label: describeShort(v) })),
  ];
  // The selected version's own path of a changed file, when that version has the file.
  const selectedIsNewer = samePoint(selected, state.to);
  const pathInSelected = (c: FileChange): string | null => (selectedIsNewer ? afterPath(c) : beforePath(c));
  const file = state.file;

  return (
    <>
      <div className="flex flex-wrap items-start gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold" data-slot="history-detail-title">
            {selected.kind === 'now' ? t('history.now') : (name ?? t('history.unnamed'))}
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            {version ? (
              <>
                {when(version.at)}
                {version.author !== null ? (
                  <>
                    {' · '}
                    <bdi>{t('history.by', { name: version.author })}</bdi>
                  </>
                ) : null}
              </>
            ) : (
              t('history.nowDetail')
            )}
          </p>
        </div>
        {!readOnly && version ? (
          <div className="flex flex-wrap gap-1">
            <Button variant="ghost" size="sm" onClick={() => onName(version)} data-slot="history-name">
              <Pencil aria-hidden />
              {version.label === null ? t('history.actions.name') : t('history.actions.rename')}
            </Button>
            {version.label !== null ? (
              <Button variant="ghost" size="sm" onClick={() => onRemoveName(version)} data-slot="history-remove-name">
                <X aria-hidden />
                {t('history.actions.removeName')}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => onRestore(version.id)} data-slot="history-restore">
              <RotateCcw aria-hidden />
              {t('history.actions.restore')}
            </Button>
          </div>
        ) : null}
      </div>

      {state.result ? <ResultNote state={state} describe={describe} onDismiss={onDismiss} /> : null}

      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <p className="min-w-0 flex-1 text-sm" data-slot="history-comparison">
          {t('history.compare.statement', { from: describe(state.from), to: describe(state.to) })}
        </p>
        <Select
          items={compareItems}
          value={compareValue}
          onValueChange={(value) => {
            if (value === 'previous') onCompare({ kind: 'previous' });
            else if (value === 'now') onCompare({ kind: 'now' });
            else if (typeof value === 'string' && value.startsWith('v:')) onCompare({ kind: 'version', id: value.slice(2) });
          }}
        >
          <SelectTrigger size="sm" aria-label={t('history.compare.label')} className="max-w-64 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {compareItems.map((item) => (
              <SelectItem key={item.value} value={item.value} className="text-xs">
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="ghost" size="sm" aria-pressed={mode === 'side-by-side'} onClick={() => onMode(mode === 'side-by-side' ? 'unified' : 'side-by-side')}>
          <Columns2 aria-hidden />
          {t('history.sideBySide')}
        </Button>
      </div>

      {state.changes !== null && state.changes.length === 0 ? (
        <p className="m-auto p-6 text-center text-sm text-muted-foreground" data-slot="history-no-changes">
          {t('history.noFileChanges')}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ul
            ref={filesRef}
            aria-label={t('history.files')}
            data-slot="history-files"
            onKeyDown={onRovingKey}
            className="flex w-64 shrink-0 flex-col gap-0.5 overflow-y-auto border-e p-2"
          >
            {(state.changes ?? []).map((c) => {
              const key = changeKey(c);
              const current = file?.key === key;
              return (
                <li key={key}>
                  <button
                    type="button"
                    {...{ [ITEM]: '' }}
                    aria-current={current ? 'true' : undefined}
                    data-slot="history-file"
                    data-kind={c.kind}
                    data-path={c.path}
                    onClick={() => onFile(key)}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1 text-start text-xs outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50',
                      current && 'bg-accent text-accent-foreground hover:bg-accent',
                    )}
                  >
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                      <Badge variant={KIND_VARIANT[c.kind]} className="shrink-0">
                        {t(`history.kinds.${c.kind}`)}
                      </Badge>
                      <span className="min-w-0 truncate font-mono" title={c.path}>
                        {c.path}
                      </span>
                    </span>
                    {c.kind === 'renamed' ? (
                      <span className={cn('w-full truncate font-mono', current ? 'text-accent-foreground' : 'text-muted-foreground')} title={c.from}>
                        {t('history.renamedFrom', { path: c.from })}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex min-w-0 flex-1 flex-col" data-slot="history-file-view" data-path={file?.change.path}>
            {file ? (
              <>
                {!readOnly && selected.kind === 'version' && pathInSelected(file.change) !== null ? (
                  <div className="flex items-center justify-end border-b px-2 py-1">
                    <Button variant="ghost" size="sm" onClick={() => onRestoreFile(selected.id, pathInSelected(file.change) ?? '')} data-slot="history-restore-file">
                      <RotateCcw aria-hidden />
                      {t('history.actions.restoreFile')}
                    </Button>
                  </div>
                ) : null}
                <FileDiff file={file} mode={mode} short={short} state={state} language={language} />
              </>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}

function FileDiff({ file, mode, short, state, language }: { file: FileView; mode: 'unified' | 'side-by-side'; short(p: Point): string; state: BrowserState; language: string }) {
  const t = useT('editor');
  const { before, after } = file;
  if (before?.kind === 'binary' || after?.kind === 'binary') {
    const size = (side: typeof before) => (side === null ? t('history.binary.absent') : side.kind === 'binary' ? formatBytes(side.size, language) : t('history.binary.text'));
    return (
      <div className="flex flex-col gap-3 p-4 text-sm" data-slot="history-binary">
        <p className="flex items-center gap-2 font-medium">
          <FileImage aria-hidden className="size-4" />
          {file.change.kind === 'added' ? t('history.binary.added') : file.change.kind === 'removed' ? t('history.binary.removed') : t('history.binary.changed')}
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">{short(state.from)}</dt>
          <dd data-slot="history-binary-before">{size(before)}</dd>
          <dt className="text-muted-foreground">{short(state.to)}</dt>
          <dd data-slot="history-binary-after">{size(after)}</dd>
        </dl>
      </div>
    );
  }
  const path = file.change.path;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {file.change.kind === 'renamed' && !file.change.changed ? (
        <p className="border-b px-3 py-1 text-xs text-muted-foreground">{t('history.renamedOnly', { from: file.change.from, to: path })}</p>
      ) : null}
      <DiffView before={before?.text ?? ''} after={after?.text ?? ''} beforeLabel={short(state.from)} afterLabel={short(state.to)} mode={mode} language={diffLanguage(path)} />
    </div>
  );
}

function ResultNote({ state, describe, onDismiss }: { state: BrowserState; describe(p: Point): string; onDismiss(): void }) {
  const t = useT('editor');
  const result = state.result;
  if (!result) return null;
  const version = describe({ kind: 'version', id: result.version });
  const warn = result.kind === 'restored' ? result.skipped.length > 0 : !result.restored;
  return (
    <div
      role="status"
      data-slot="history-result"
      data-kind={result.kind}
      data-skipped={result.kind === 'restored' ? result.skipped.length : result.restored ? 0 : 1}
      className={cn('flex items-start gap-2 border-b px-3 py-2 text-sm', warn ? 'bg-amber-500/10' : 'bg-muted/50')}
    >
      {warn ? <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" /> : <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" />}
      <div className="min-w-0 flex-1">
        {result.kind === 'restored' ? (
          <>
            <p>{t('history.result.restored', { version })}</p>
            {result.skipped.length > 0 ? (
              <>
                <p className="mt-1">{t('history.result.skipped')}</p>
                <ul className="mt-1 list-disc ps-5 font-mono text-xs" data-slot="history-skipped">
                  {result.skipped.map((path) => (
                    <li key={path}>{path}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : result.restored ? (
          <p>{t('history.result.fileRestored', { path: result.path, version })}</p>
        ) : (
          <p>{t('history.result.fileSkipped', { path: result.path })}</p>
        )}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={t('history.result.dismiss')} title={t('history.result.dismiss')} onClick={onDismiss}>
        <X aria-hidden />
      </Button>
    </div>
  );
}

function NameDialog({
  state,
  nameOf,
  onClose,
  onSave,
}: {
  state: { kind: 'create' } | { kind: 'rename'; version: VersionInfo } | null;
  nameOf(v: VersionInfo): string | null;
  onClose(): void;
  onSave(name: string | null): void;
}) {
  const t = useT('editor');
  const title =
    state === null ? '' : state.kind === 'create' ? t('history.nameDialog.createTitle') : state.version.label === null ? t('history.nameDialog.nameTitle') : t('history.nameDialog.renameTitle');
  return (
    <Dialog open={state !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')} data-history-dialog={state?.kind}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{state?.kind === 'create' ? t('history.nameDialog.createDescription') : t('history.nameDialog.renameDescription')}</DialogDescription>
        </DialogHeader>
        {state ? (
          <NameForm
            key={state.kind === 'create' ? 'create' : state.version.id}
            initial={state.kind === 'rename' ? (nameOf(state.version) ?? '') : ''}
            allowEmpty={state.kind === 'rename'}
            onCancel={onClose}
            onSave={onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function NameForm({ initial, allowEmpty, onCancel, onSave }: { initial: string; allowEmpty: boolean; onCancel(): void; onSave(name: string | null): void }) {
  const t = useT('editor');
  const id = useId();
  const hintId = useId();
  const [value, setValue] = useState(initial);
  const name = cleanName(value, MAX_VERSION_NAME_LENGTH);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name === null && !allowEmpty) return;
    onSave(name);
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{t('history.nameDialog.label')}</Label>
        <Input
          id={id}
          value={value}
          autoFocus
          autoComplete="off"
          maxLength={MAX_VERSION_NAME_LENGTH}
          aria-describedby={hintId}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setValue(e.target.value)}
        />
        <p id={hintId} className="text-xs text-muted-foreground">
          {allowEmpty ? t('history.nameDialog.hintRename', { count: MAX_VERSION_NAME_LENGTH }) : t('history.nameDialog.hint', { count: MAX_VERSION_NAME_LENGTH })}
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={name === null && !allowEmpty}>
          {t('common:actions.save')}
        </Button>
      </DialogFooter>
    </form>
  );
}
