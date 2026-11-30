import { NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR, type ProjectDocument, type ProjectReview } from '@core/application';
import { MAX_COMMENT_LENGTH, presenceColor } from '@core/domain';
import { useT } from '@lib/i18n';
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
  Label,
  Switch,
  Textarea,
  cn,
} from '@lib/ui';
import { Check, ChevronRight, CircleSlash, MessageSquare, Pencil, Reply, RotateCcw, Trash2, X } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { displayName, safeColor } from '../collab/names';
import {
  CHANGE_PREVIEW,
  MESSAGE_PREVIEW,
  PAGE_SIZE,
  preview,
  when,
  type ChangeView,
  type DraftStore,
  type ItemView,
  type ReviewFeed,
  type ReviewSelection,
  type ThreadView,
} from './model';

export interface ReviewPanelProps {
  review: ProjectReview;
  /** The session's review as snapshots; its path is the open file. */
  feed: ReviewFeed;
  selection: ReviewSelection;
  drafts: DraftStore;
  /** A viewer reads everything and is offered nothing that changes it. */
  readOnly: boolean;
  /** The name this device writes under: its own messages can be edited and deleted. */
  me: string;
  onClose(): void;
  /** The clock that says which day is today (stories fix it). */
  now?: () => number;
  /** The time zone of times and days; the browser's by default. */
  timeZone?: string;
  /** The heading takes the focus when the panel opens (opened from its control; not when a mark in the editor opened it). */
  focusOnOpen?: boolean;
}

const SELECT = 'data-review-select';
const SHORTCUT_PC = 'Ctrl+Alt+M';
const SHORTCUT_MAC = '⌘⌥M';

type Confirm = { kind: 'accept-all' | 'reject-all'; path: string; count: number } | { kind: 'thread'; thread: ThreadView };

/** What an item can do, from the panel. Stable for the panel's life, so memoized items do not draw again. */
interface Actions {
  select(id: string): void;
  reply(threadId: string, text: string): boolean;
  edit(threadId: string, messageId: string, text: string): boolean;
  deleteMessage(thread: ThreadView, messageId: string): void;
  resolve(threadId: string, resolved: boolean): void;
  confirmDelete(thread: ThreadView): void;
  accept(id: string): void;
  reject(id: string): void;
}

/** How an item names people and times. */
interface Labels {
  author(raw: string): string;
  time(at: number): { iso: string; text: string };
}

function useLabels(now: () => number, timeZone: string | undefined): Labels {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const language = i18n.language;
  const anonymous = t('review.anonymous');
  const yesterday = t('review.yesterday', { time: '\u0001' });
  // A new object only when the language or the clock's day may have changed.
  const day = Math.floor(now() / 3_600_000);
  return useMemo(
    () => ({
      author: (raw: string) => (raw === SIGNED_OUT_AUTHOR ? anonymous : displayName(raw, anonymous)),
      time: (at: number) => {
        const w = when(at, now(), language, timeZone);
        return { iso: new Date(at).toISOString(), text: w.kind === 'yesterday' ? yesterday.replace('\u0001', w.text) : w.text };
      },
    }),
    // `day` stands for now(): the labels change when the day does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [anonymous, yesterday, language, timeZone, day],
  );
}

/** Moves the focus between the items' first buttons with the arrow keys, Home and End. */
function onItemsKey(e: KeyboardEvent<HTMLElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const target = e.target as HTMLElement;
  if (!target.hasAttribute(SELECT)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(`[${SELECT}]`)];
  const at = items.indexOf(target);
  if (at < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.min(items.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
  items[next]?.focus();
}

/**
 * The review panel, beside the editor: the open file's comment threads and
 * suggestions in text order (each with its author and time), threads whose text
 * is gone and resolved threads apart, the track-changes switch, and for editors
 * every action on them. Selecting an item marks it in the editor and scrolls the
 * editor to it; an item reached in the editor is selected and scrolled to here.
 */
export function ReviewPanel({ review, feed, selection, drafts, readOnly, me, onClose, now = Date.now, timeZone, focusOnOpen = false }: ReviewPanelProps) {
  const t = useT('editor');
  const snapshot = useSyncExternalStore(feed.subscribe, feed.getSnapshot);
  const selected = useSyncExternalStore(selection.subscribe, selection.get);
  const draft = useSyncExternalStore(drafts.subscribe, drafts.get);
  const labels = useLabels(now, timeZone);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // Items drawn, per file: back to one page when another file is shown.
  const [paging, setPaging] = useState<{ path: string | null; limit: number }>({ path: null, limit: PAGE_SIZE });
  const [showResolved, setShowResolved] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const path = snapshot.path;

  // Opened from its control: the heading takes the focus, so the keyboard is in the panel.
  const focusFirst = useRef(focusOnOpen);
  useEffect(() => {
    if (focusFirst.current && drafts.get()?.focus !== true) heading.current?.focus();
  }, [drafts]);

  // An item reached in the editor is drawn even when it is on a later page.
  const reached = selected.id !== null && selected.from === 'editor' ? snapshot.open.findIndex((v) => v.id === selected.id) : -1;
  const limit = Math.max(paging.path === path ? paging.limit : PAGE_SIZE, reached >= 0 ? Math.ceil((reached + 1) / PAGE_SIZE) * PAGE_SIZE : 0);
  const showMore = () => setPaging({ path, limit: limit + PAGE_SIZE });

  /** Runs a change; says in words why it did not happen. */
  const act = useCallback(
    (run: () => void): boolean => {
      try {
        run();
        feed.refresh();
        return true;
      } catch (error) {
        toast.error(
          error instanceof ReadOnlyProjectError
            ? t('review.errors.readOnly')
            : error instanceof NotOwnMessageError
              ? t('review.errors.notOwn')
              : error instanceof Error && /^(no |unknown )/i.test(error.message)
                ? t('review.errors.gone')
                : t('review.errors.other'),
        );
        return false;
      }
    },
    [feed, t],
  );

  const actions = useMemo<Actions>(
    () => ({
      select: (id) => selection.select(id, 'panel'),
      reply: (threadId, text) => act(() => review.reply(threadId, text)),
      edit: (threadId, messageId, text) => act(() => review.editMessage(threadId, messageId, text)),
      deleteMessage: (thread, messageId) => {
        // The last message: the thread goes with it, so it is confirmed like deleting the thread.
        if (thread.messages.length === 1) setConfirm({ kind: 'thread', thread });
        else act(() => review.deleteMessage(thread.id, messageId));
      },
      resolve: (threadId, resolved) => act(() => review.setResolved(threadId, resolved)),
      confirmDelete: (thread) => setConfirm({ kind: 'thread', thread }),
      accept: (id) => act(() => review.accept(id)),
      reject: (id) => act(() => review.reject(id)),
    }),
    [act, review, selection],
  );

  // An item reached in the editor is scrolled to, without taking the focus.
  useEffect(() => {
    if (selected.id === null || selected.from !== 'editor') return;
    list.current?.querySelector<HTMLElement>(`[data-review-id="${CSS.escape(selected.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  // Another person's new comment or reply, said politely; never one's own typing.
  const lastArrival = useRef(snapshot.arrival?.seq ?? 0);
  useEffect(() => {
    const a = snapshot.arrival;
    if (!a || a.seq === lastArrival.current) return;
    lastArrival.current = a.seq;
    const text = preview(a.text.replace(/\s+/g, ' '), 200).text;
    setAnnouncement(t(a.kind === 'reply' ? 'review.announce.reply' : 'review.announce.comment', { author: labels.author(a.author), text }));
  }, [snapshot.arrival, labels, t]);

  const confirmTexts = (c: Confirm): { title: string; body: string; action: string } => {
    if (c.kind === 'thread') {
      return {
        title: t('review.thread.deleteTitle'),
        body: t('review.thread.deleteBody', { count: c.thread.messages.length, author: labels.author(c.thread.messages[0]?.author ?? '') }),
        action: t('review.thread.delete'),
      };
    }
    return c.kind === 'accept-all'
      ? { title: t('review.all.acceptTitle', { count: c.count, path: c.path }), body: t('review.all.acceptBody'), action: t('review.all.accept') }
      : { title: t('review.all.rejectTitle', { count: c.count, path: c.path }), body: t('review.all.rejectBody'), action: t('review.all.reject') };
  };

  const visible = snapshot.open.slice(0, limit);
  const empty = snapshot.open.length === 0 && snapshot.detached.length === 0 && snapshot.resolved.length === 0;
  const shortcut = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? SHORTCUT_MAC : SHORTCUT_PC;
  const showDraft = draft !== null && draft.path === path && !readOnly;

  return (
    <section aria-labelledby="review-heading" data-slot="review-panel" data-path={path ?? undefined} className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-2">
        <MessageSquare aria-hidden className="size-4 text-muted-foreground" />
        <h2 id="review-heading" ref={heading} tabIndex={-1} className="text-sm font-semibold outline-none">
          {t('review.title')}
        </h2>
        {path !== null ? (
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={path}>
            {path}
          </span>
        ) : null}
        <Button variant="ghost" size="icon-sm" className="ms-auto" aria-label={t('review.close')} title={t('review.close')} onClick={onClose} data-slot="review-close">
          <X aria-hidden />
        </Button>
      </div>

      <TrackingControl review={review} tracking={snapshot.tracking} readOnly={readOnly} act={act} />

      {readOnly ? (
        <p className="border-b px-3 py-2 text-xs text-muted-foreground" data-slot="review-read-only">
          {t('review.readOnly')}
        </p>
      ) : null}

      {!readOnly && path !== null && snapshot.changeCount > 0 ? (
        <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5" data-slot="review-all">
          <Button variant="outline" size="sm" onClick={() => setConfirm({ kind: 'accept-all', path, count: snapshot.changeCount })} data-slot="review-accept-all">
            <Check aria-hidden />
            {t('review.all.accept')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setConfirm({ kind: 'reject-all', path, count: snapshot.changeCount })} data-slot="review-reject-all">
            <CircleSlash aria-hidden />
            {t('review.all.reject')}
          </Button>
        </div>
      ) : null}

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto" data-slot="review-scroll">
        {showDraft ? <DraftBox drafts={drafts} review={review} selection={selection} feed={feed} /> : null}

        {path === null ? (
          <p className="p-4 text-sm text-muted-foreground" data-slot="review-no-file">
            {t('review.noFile')}
          </p>
        ) : empty && !showDraft ? (
          <div className="flex flex-col gap-1 p-4 text-sm text-muted-foreground" data-slot="review-empty">
            <p>{t('review.empty')}</p>
            <p className="text-xs">{readOnly ? t('review.emptyHintViewer') : t('review.emptyHint', { shortcut })}</p>
          </div>
        ) : null}

        {snapshot.open.length > 0 && path !== null ? (
          <ul aria-label={t('review.listLabel', { path })} data-slot="review-list" data-count={snapshot.open.length} onKeyDown={onItemsKey} className="flex flex-col gap-1.5 p-2">
            {visible.map((v) => (
              <li key={v.id}>
                <Item view={v} selected={selected.id === v.id} readOnly={readOnly} me={me} actions={actions} labels={labels} />
              </li>
            ))}
          </ul>
        ) : null}
        {snapshot.open.length > visible.length ? (
          <div className="px-2 pb-2">
            <Button variant="ghost" size="sm" className="w-full" onClick={showMore} data-slot="review-more">
              {t('review.more', { count: Math.min(PAGE_SIZE, snapshot.open.length - visible.length) })}
            </Button>
          </div>
        ) : null}

        {snapshot.detached.length > 0 ? (
          <div className="border-t" data-slot="review-detached">
            <h3 id="review-detached-heading" className="px-3 pt-2 text-xs font-medium text-muted-foreground">
              {t('review.detached.heading')}
            </h3>
            <ul aria-labelledby="review-detached-heading" onKeyDown={onItemsKey} className="flex flex-col gap-1.5 p-2">
              {snapshot.detached.map((v) => (
                <li key={v.id}>
                  <Item view={v} selected={selected.id === v.id} readOnly={readOnly} me={me} actions={actions} labels={labels} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {snapshot.resolved.length > 0 ? (
          <div className="border-t" data-slot="review-resolved">
            <h3 className="px-1 pt-1">
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={showResolved}
                aria-controls="review-resolved-list"
                onClick={() => setShowResolved((s) => !s)}
                data-slot="review-resolved-toggle"
                className="text-xs text-muted-foreground"
              >
                <ChevronRight aria-hidden className={cn('transition-transform', showResolved && 'rotate-90')} />
                {showResolved ? t('review.resolved.hide', { count: snapshot.resolved.length }) : t('review.resolved.show', { count: snapshot.resolved.length })}
              </Button>
            </h3>
            {showResolved ? (
              <ul id="review-resolved-list" aria-label={t('review.resolved.heading')} onKeyDown={onItemsKey} className="flex flex-col gap-1.5 p-2">
                {snapshot.resolved.map((v) => (
                  <li key={v.id}>
                    <Item view={v} selected={selected.id === v.id} readOnly={readOnly} me={me} actions={actions} labels={labels} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      <p role="status" aria-live="polite" className="sr-only" data-slot="review-announce">
        {announcement}
      </p>

      <AlertDialog open={confirm !== null} onOpenChange={(o) => (o ? null : setConfirm(null))}>
        {confirm ? (
          <AlertDialogContent data-review-confirm={confirm.kind}>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">{confirmTexts(confirm).title}</AlertDialogTitle>
              <AlertDialogDescription className="break-words">{confirmTexts(confirm).body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant={confirm.kind === 'accept-all' ? 'default' : 'destructive'}
                data-review-action={confirm.kind}
                onClick={() => {
                  const c = confirm;
                  setConfirm(null);
                  if (c.kind === 'thread') {
                    act(() => review.deleteThread(c.thread.id));
                    return;
                  }
                  let count = 0;
                  const ok = act(() => {
                    count = c.kind === 'accept-all' ? review.acceptAll(c.path) : review.rejectAll(c.path);
                  });
                  if (ok) toast.success(c.kind === 'accept-all' ? t('review.all.accepted', { count }) : t('review.all.rejected', { count }));
                }}
              >
                {confirmTexts(confirm).action}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </section>
  );
}

/** The project's switch: one step to turn off. A viewer reads its state. */
function TrackingControl({ review, tracking, readOnly, act }: { review: ProjectReview; tracking: boolean; readOnly: boolean; act(run: () => void): boolean }) {
  const t = useT('editor');
  const hintId = useId();
  if (readOnly) {
    return (
      <p className="border-b px-3 py-2 text-xs font-medium" data-slot="review-tracking" data-on={tracking}>
        {tracking ? t('review.tracking.stateOn') : t('review.tracking.stateOff')}
      </p>
    );
  }
  return (
    <div className={cn('flex flex-col gap-0.5 border-b px-3 py-2', tracking && 'bg-amber-500/10')} data-slot="review-tracking" data-on={tracking}>
      <label className="flex items-center gap-2 text-sm font-medium">
        <Switch
          checked={tracking}
          onCheckedChange={(on: boolean) => act(() => review.setTracking(on))}
          aria-label={t('review.tracking.label')}
          aria-describedby={hintId}
          data-slot="review-tracking-switch"
        />
        {t('review.tracking.label')}
      </label>
      <p id={hintId} className={cn('text-xs', tracking ? 'text-foreground' : 'text-muted-foreground')}>
        {tracking ? t('review.tracking.stateOn') : t('review.tracking.hint')}
      </p>
    </div>
  );
}

/** The box of a new comment: it belongs to the text selected when it was opened, and says so when that text is gone. */
function DraftBox({ drafts, review, selection, feed }: { drafts: DraftStore; review: ProjectReview; selection: ReviewSelection; feed: ReviewFeed }) {
  const t = useT('editor');
  const draft = useSyncExternalStore(drafts.subscribe, drafts.get);
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const placed = draft?.placed ?? 0;
  // Each time it is placed on a selection, and only then, the box takes the focus.
  useEffect(() => {
    if (drafts.get()?.focus !== true) return;
    box.current?.focus();
    drafts.focused();
  }, [placed, drafts]);
  if (!draft) return null;
  const gone = draft.range === null;
  const words = draft.words.trim();
  const post = () => {
    const range = draft.range;
    if (range === null || words === '') return;
    try {
      const thread = review.startThread(draft.path, range, words);
      drafts.clear();
      feed.refresh();
      selection.select(thread.id, 'panel');
    } catch (error) {
      // The text went between the last change and the click: keep the words, say so.
      if (error instanceof ReadOnlyProjectError) toast.error(t('review.errors.readOnly'));
      else drafts.follow(null);
    }
  };
  return (
    <form
      className="m-2 flex flex-col gap-2 rounded-lg border bg-card p-2"
      data-slot="review-draft"
      data-gone={gone}
      onSubmit={(e) => {
        e.preventDefault();
        post();
      }}
    >
      <Label htmlFor={id}>{t('review.newComment.label')}</Label>
      <Quote text={draft.quote} />
      {gone ? (
        <p role="alert" className="rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-foreground" data-slot="review-draft-gone">
          {t('review.newComment.gone')}
        </p>
      ) : null}
      <Textarea
        id={id}
        ref={box}
        value={draft.words}
        maxLength={MAX_COMMENT_LENGTH}
        aria-describedby={`${id}-limit`}
        onChange={(e) => drafts.setWords(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            post();
          }
          if (e.key === 'Escape') drafts.clear();
        }}
        className="max-h-60 min-h-16 text-sm"
      />
      <p id={`${id}-limit`} className="text-xs text-muted-foreground">
        {t('review.newComment.limit', { count: MAX_COMMENT_LENGTH })}
      </p>
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => drafts.clear()}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={gone || words === ''} data-slot="review-draft-post">
          {t('review.newComment.post')}
        </Button>
      </div>
    </form>
  );
}

function Quote({ text }: { text: string }) {
  const t = useT('editor');
  const shown = preview(text.replace(/\s+/g, ' ').trim(), 120);
  return (
    <p className="truncate border-s-2 ps-2 text-xs text-muted-foreground italic" title={text} data-slot="review-quote">
      {t('review.thread.quote', { quote: shown.cut ? `${shown.text}…` : shown.text })}
    </p>
  );
}

function Dot({ author }: { author: string }) {
  return <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: safeColor(presenceColor(author)) }} />;
}

function When({ at, labels }: { at: number; labels: Labels }) {
  const w = labels.time(at);
  return (
    <time dateTime={w.iso} className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {w.text}
    </time>
  );
}

/** A long text cut, with a button to read all of it (in a scrolling box, for a very long one). */
function LongText({ text, max, className, as = 'p' }: { text: string; max: number; className?: string; as?: 'p' | 'del' | 'ins' }) {
  const t = useT('editor');
  const [open, setOpen] = useState(false);
  const id = useId();
  const cut = preview(text, max);
  const Tag = as;
  return (
    <div className="flex flex-col items-start gap-0.5">
      <div id={id} className={cn('w-full', open && cut.cut && 'max-h-72 overflow-y-auto rounded-md')} tabIndex={open && cut.cut ? 0 : undefined}>
        <Tag className={cn('text-sm break-words whitespace-pre-wrap', className)}>
          {open || !cut.cut ? text : `${cut.text}…`}
        </Tag>
      </div>
      {cut.cut ? (
        <Button variant="link" size="xs" className="h-auto px-0" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} data-slot="review-show-all">
          {open ? t('review.showLess') : t('review.showAll')}
        </Button>
      ) : null}
    </div>
  );
}

interface ItemProps {
  view: ItemView;
  selected: boolean;
  readOnly: boolean;
  me: string;
  actions: Actions;
  labels: Labels;
}

/** One thread or suggestion. Memoized: typing elsewhere in the file does not draw it again. */
const Item = memo(function Item(props: ItemProps) {
  return props.view.kind === 'thread' ? <ThreadItem {...props} view={props.view} /> : <ChangeItem {...props} view={props.view} />;
});

function Frame({ id, slot, selected, extra, children }: { id: string; slot: string; selected: boolean; extra?: Record<string, string | boolean>; children: ReactNode }) {
  return (
    <article
      data-slot={slot}
      data-review-id={id}
      data-selected={selected}
      {...extra}
      className={cn('flex flex-col gap-1.5 rounded-lg border p-2 [contain-intrinsic-size:auto_6rem] [content-visibility:auto]', selected ? 'border-ring bg-accent/40 ring-2 ring-ring/40' : 'bg-card')}
    >
      {children}
    </article>
  );
}

function SelectButton({ id, selected, onSelect, children }: { id: string; selected: boolean; onSelect(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      id={id}
      {...{ [SELECT]: '' }}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      className="flex w-full min-w-0 items-baseline gap-1.5 rounded-md text-start text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
    </button>
  );
}

function ThreadItem({ view, selected, readOnly, me, actions, labels }: ItemProps & { view: ThreadView }) {
  const t = useT('editor');
  const titleId = useId();
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const first = view.messages[0];
  const author = labels.author(first?.author ?? '');
  const replyBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (replying) replyBox.current?.focus();
  }, [replying]);
  const sendReply = () => {
    const text = reply.trim();
    if (text === '') return;
    if (actions.reply(view.id, text)) {
      setReply('');
      setReplying(false);
    }
  };
  return (
    <Frame id={view.id} slot="review-thread" selected={selected} extra={{ 'data-resolved': view.resolved, 'data-detached': view.detached, 'aria-labelledby': titleId }}>
      <SelectButton id={titleId} selected={selected} onSelect={() => actions.select(view.id)}>
        <Dot author={first?.author ?? ''} />
        <span className="min-w-0 flex-1 font-medium break-words">
          <bdi>{t('review.thread.title', { author })}</bdi>
        </span>
        {first ? <When at={first.at} labels={labels} /> : null}
      </SelectButton>
      {view.detached ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" data-slot="review-detached-badge">
            {t('review.detached.badge')}
          </Badge>
          <span className="text-xs text-muted-foreground">{t('review.detached.hint')}</span>
        </div>
      ) : null}
      <Quote text={view.quote} />
      <ol className="flex flex-col gap-2">
        {view.messages.map((m, i) => {
          const own = !readOnly && m.author === me;
          return (
            <li key={m.id} data-slot="review-message" data-message-id={m.id} className={cn('flex flex-col gap-0.5', i > 0 && 'border-s-2 ps-2')}>
              {i > 0 ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <Dot author={m.author} />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    <bdi>{labels.author(m.author)}</bdi>
                  </span>
                  <When at={m.at} labels={labels} />
                </div>
              ) : null}
              {editing === m.id ? (
                <EditBox
                  initial={m.text}
                  onCancel={() => setEditing(null)}
                  onSave={(text) => {
                    if (actions.edit(view.id, m.id, text)) setEditing(null);
                  }}
                />
              ) : (
                <LongText text={m.text} max={MESSAGE_PREVIEW} />
              )}
              <div className="flex items-center gap-1">
                {m.edited ? <span className="text-xs text-muted-foreground">({t('review.thread.edited')})</span> : null}
                {own && editing !== m.id ? (
                  <>
                    <Button variant="ghost" size="xs" aria-label={t('review.message.editLabel')} onClick={() => setEditing(m.id)} data-slot="review-message-edit">
                      <Pencil aria-hidden />
                      {t('review.message.edit')}
                    </Button>
                    <Button variant="ghost" size="xs" aria-label={t('review.message.deleteLabel')} onClick={() => actions.deleteMessage(view, m.id)} data-slot="review-message-delete">
                      <Trash2 aria-hidden />
                      {t('review.message.delete')}
                    </Button>
                  </>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {readOnly ? null : replying ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            sendReply();
          }}
        >
          <Label htmlFor={`${titleId}-reply`} className="text-xs">
            {t('review.thread.replyLabel')}
          </Label>
          <Textarea
            id={`${titleId}-reply`}
            ref={replyBox}
            value={reply}
            maxLength={MAX_COMMENT_LENGTH}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                sendReply();
              }
              if (e.key === 'Escape') setReplying(false);
            }}
            className="max-h-48 min-h-12 text-sm"
          />
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReplying(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={reply.trim() === ''} data-slot="review-reply-send">
              {t('review.thread.send')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="xs" aria-label={t('review.thread.replyTo', { author })} onClick={() => setReplying(true)} data-slot="review-reply">
            <Reply aria-hidden />
            {t('review.thread.reply')}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            aria-label={view.resolved ? t('review.thread.reopenLabel', { author }) : t('review.thread.resolveLabel', { author })}
            onClick={() => actions.resolve(view.id, !view.resolved)}
            data-slot={view.resolved ? 'review-reopen' : 'review-resolve'}
          >
            {view.resolved ? <RotateCcw aria-hidden /> : <Check aria-hidden />}
            {view.resolved ? t('review.thread.reopen') : t('review.thread.resolve')}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="ms-auto"
            aria-label={t('review.thread.deleteLabel', { author })}
            title={t('review.thread.deleteLabel', { author })}
            onClick={() => actions.confirmDelete(view)}
            data-slot="review-delete-thread"
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      )}
    </Frame>
  );
}

function EditBox({ initial, onCancel, onSave }: { initial: string; onCancel(): void; onSave(text: string): void }) {
  const t = useT('editor');
  const id = useId();
  const [value, setValue] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  const save = () => {
    const text = value.trim();
    if (text !== '') onSave(text);
  };
  return (
    <form
      className="flex flex-col gap-1.5"
      data-slot="review-edit"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Label htmlFor={id} className="text-xs">
        {t('review.message.editBox')}
      </Label>
      <Textarea
        id={id}
        ref={box}
        value={value}
        maxLength={MAX_COMMENT_LENGTH}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
          if (e.key === 'Escape') onCancel();
        }}
        className="max-h-60 min-h-12 text-sm"
      />
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={value.trim() === ''}>
          {t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}

function ChangeItem({ view, selected, readOnly, actions, labels }: ItemProps & { view: ChangeView }) {
  const t = useT('editor');
  const titleId = useId();
  const author = labels.author(view.author);
  const insertion = view.kind === 'insert';
  const blank = view.text.trim() === '';
  return (
    <Frame id={view.id} slot="review-change" selected={selected} extra={{ 'data-kind': view.kind, 'aria-labelledby': titleId }}>
      <SelectButton id={titleId} selected={selected} onSelect={() => actions.select(view.id)}>
        <Dot author={view.author} />
        <span className="min-w-0 flex-1 font-medium break-words">
          <bdi>{insertion ? t('review.change.insertion', { author }) : t('review.change.deletion', { author })}</bdi>
        </span>
        <When at={view.at} labels={labels} />
      </SelectButton>
      <div className="flex flex-col gap-0.5 rounded-md bg-muted/50 px-2 py-1">
        <span className="sr-only">{insertion ? t('review.change.inserted') : t('review.change.deleted')}</span>
        {blank ? (
          <span className="text-xs text-muted-foreground italic">{t('review.whitespace')}</span>
        ) : (
          <LongText
            text={view.text}
            max={CHANGE_PREVIEW}
            as={insertion ? 'ins' : 'del'}
            className={insertion ? 'font-mono text-xs' : 'font-mono text-xs text-muted-foreground line-through'}
          />
        )}
      </div>
      {view.cutFrom !== null ? <p className="text-xs text-muted-foreground">{t('review.change.cutFrom', { author: labels.author(view.cutFrom) })}</p> : null}
      {readOnly ? null : (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            aria-label={insertion ? t('review.change.acceptInsertion', { author }) : t('review.change.acceptDeletion', { author })}
            onClick={() => actions.accept(view.id)}
            data-slot="review-accept"
          >
            <Check aria-hidden />
            {t('review.change.accept')}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            aria-label={insertion ? t('review.change.rejectInsertion', { author }) : t('review.change.rejectDeletion', { author })}
            onClick={() => actions.reject(view.id)}
            data-slot="review-reject"
          >
            <X aria-hidden />
            {t('review.change.reject')}
          </Button>
        </div>
      )}
    </Frame>
  );
}

/** Keeps the comment being written on its text while the file changes (here or from a collaborator). */
export function useFollowDraft(drafts: DraftStore, document: ProjectDocument): void {
  useEffect(
    () =>
      document.onChange((e) => {
        const d = drafts.get();
        if (!d || !e.paths.has(d.path)) return;
        drafts.follow(textOf(document, d.path));
      }),
    [drafts, document],
  );
}

function textOf(document: ProjectDocument, path: string): string | null {
  try {
    return document.listFiles().get(path)?.kind === 'text' ? document.readText(path) : null;
  } catch {
    return null;
  }
}
