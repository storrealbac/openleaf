import type { ChatMessage, ProjectChat } from '@core/application';
import { MAX_CHAT_MESSAGE_LENGTH, chatSegments, presenceColor } from '@core/domain';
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
  Button,
  Label,
  Textarea,
  cn,
} from '@lib/ui';
import { ArrowDown, CloudOff, HardDrive, MessagesSquare, Pencil, Send, Trash2, X } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName, safeColor } from '../collab/names';
import { ChatText, type MathLoader } from './ChatText';
import { useCanPost, useChatMessages, useMarkRead, type ChatConnection } from './hooks';
import {
  ArrivalWatcher,
  BOTTOM_SLACK_PX,
  CHAT_PREVIEW,
  counter,
  cutSegments,
  dayLabel,
  earlierAnchor,
  groupMessages,
  isSignedOutName,
  refusalOf,
  sendsOnEnter,
  shortText,
  timeLabel,
  windowStart,
  type ChatGroup,
  type Refusal,
} from './model';

export interface ChatPaneProps {
  chat: ProjectChat;
  /** This account's author id (its email in lower case; '' signed out): its own messages can be edited. */
  me: string;
  /** A viewer reads the messages and is offered nothing that writes. */
  readOnly: boolean;
  /** How the chat reaches the others (hooks.ts chatConnection). */
  connection: ChatConnection;
  onClose(): void;
  /** The pane is on screen (false while the history covers it): messages are marked read only then. */
  active?: boolean;
  /** The clock that says which day is today (stories fix it). */
  now?: () => number;
  /** The time zone of times and days; the browser's by default. */
  timeZone?: string;
  /** The text box (a viewer: the heading) takes the focus when the pane opens. */
  focusOnOpen?: boolean;
  /** Typesets formulas; without it they show as their source. */
  math?: MathLoader;
  /** Stories: what the text box holds at first. */
  initialDraft?: string;
}

/** How a person's name is shown: the signed-out author translated, hidden characters dropped. */
function useNameOf(): (name: string) => string {
  const t = useT('editor');
  const anonymous = t('chat.anonymous');
  return useCallback((name: string) => (isSignedOutName(name) ? anonymous : displayName(name, anonymous)), [anonymous]);
}

/**
 * The project's chat, beside the editor (M4i): the messages by day and author,
 * the last page first and older ones on scrolling up; a text box for editors
 * (Enter sends, Shift+Enter breaks the line); edit and delete; what the
 * connection means for the messages written now. The list is a `log`; a new
 * message from someone else is said once, politely, through one status line.
 */
export function ChatPane({ chat, me, readOnly, connection, onClose, active = true, now = Date.now, timeZone, focusOnOpen = false, math, initialDraft = '' }: ChatPaneProps) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const language = i18n.language;
  const nameOf = useNameOf();
  const messages = useChatMessages(chat);
  const canPost = useCanPost(chat);
  useMarkRead(chat, active);
  // An editor's chat this version cannot read (ChatError 'unreadable'): nothing to show, nothing to write.
  const [refusedUnreadable, setRefusedUnreadable] = useState(false);
  const unreadable = !readOnly && (!canPost || refusedUnreadable);
  const canWrite = !readOnly && !unreadable;

  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [refusal, setRefusal] = useState<{ reason: Refusal; length: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ChatMessage | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [newBelow, setNewBelow] = useState(false);

  // Opened from its control: the text box takes the focus (a viewer's: the heading).
  const focusFirst = useRef(focusOnOpen);
  useEffect(() => {
    if (!focusFirst.current) return;
    (box.current ?? heading.current)?.focus();
  }, []);
  const focusBox = useCallback(() => {
    requestAnimationFrame(() => (box.current ?? heading.current)?.focus());
  }, []);

  // Which messages are drawn: the last page, or from the anchor the user scrolled back to.
  const [firstId, setFirstId] = useState<string | null>(null);
  const start = windowStart(messages, firstId);
  const visible = useMemo(() => messages.slice(start), [messages, start]);
  const days = useMemo(() => groupMessages(visible, timeZone), [visible, timeZone]);

  // Scrolling: stay at the bottom when a message arrives only if the view was there; keep the place when older ones load.
  const atBottom = useRef(true);
  const restore = useRef<{ height: number; top: number } | null>(null);
  const justPosted = useRef(false);
  const lastSeen = useRef<{ id: string; at: number } | null>(null);
  const last = visible.at(-1) ?? null;

  const loadEarlier = useCallback(() => {
    if (start === 0 || restore.current) return;
    const el = scroller.current;
    if (el) restore.current = { height: el.scrollHeight, top: el.scrollTop };
    setFirstId(earlierAnchor(messages, start));
  }, [messages, start]);

  useLayoutEffect(() => {
    const el = scroller.current;
    const r = restore.current;
    if (!el || !r) return;
    restore.current = null;
    el.scrollTop = el.scrollHeight - r.height + r.top;
  }, [start]);

  const toBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setNewBelow(false);
  }, []);

  useLayoutEffect(() => {
    const before = lastSeen.current;
    lastSeen.current = last ? { id: last.id, at: last.at } : null;
    if (!last) return;
    const el = scroller.current;
    if (!el) return;
    const posted = justPosted.current;
    justPosted.current = false;
    if (before === null || posted || atBottom.current) {
      el.scrollTop = el.scrollHeight;
      atBottom.current = true;
      return;
    }
    // Something newer than what was last at the bottom (not a removal, not an older page): say so, do not jump.
    if (before.id !== last.id && (last.at > before.at || (last.at === before.at && last.id > before.id))) setNewBelow(true);
  }, [last]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX;
    if (atBottom.current && newBelow) setNewBelow(false);
    if (el.scrollTop < 48 && start > 0) loadEarlier();
  };

  // Another person's new message, said once and politely; never one's own.
  useEffect(() => {
    const watcher = new ArrivalWatcher();
    // What is there when the pane opens is not news.
    watcher.next(chat.messages(), me);
    return chat.onChange(() => {
      const arrival = watcher.next(chat.messages(), me);
      if (arrival) setAnnouncement(t('chat.announce', { author: nameOf(arrival.author.name), text: shortText(arrival.text) }));
    });
  }, [chat, me, nameOf, t]);

  /** Runs a change; a refusal is said in words under the text box. */
  const act = useCallback((run: () => void, length = 0): boolean => {
    try {
      run();
      setRefusal(null);
      return true;
    } catch (error) {
      const reason = refusalOf(error);
      if (reason === 'unreadable') setRefusedUnreadable(true);
      setRefusal({ reason, length });
      return false;
    }
  }, []);

  const post = useCallback(
    (text: string): boolean => {
      const body = text.trim();
      if (body === '') return false;
      justPosted.current = true;
      const ok = act(() => chat.post(body), body.length);
      if (!ok) justPosted.current = false;
      return ok;
    },
    [act, chat],
  );

  const actions = useMemo<MessageActions>(
    () => ({
      edit: (id) => {
        setRefusal(null);
        setEditing(id);
      },
      cancelEdit: () => {
        setEditing(null);
        focusBox();
      },
      saveEdit: (id, text) => {
        const body = text.trim();
        if (body === '') return;
        if (act(() => chat.edit(id, body), body.length)) {
          setEditing(null);
          focusBox();
        }
      },
      remove: (m) => setConfirm(m),
    }),
    [act, chat, focusBox],
  );

  const confirmName = confirm ? nameOf(confirm.author.name) : '';
  const confirmOwn = confirm !== null && confirm.author.id === me;
  const empty = messages.length === 0;
  const today = now();

  return (
    <section
      aria-labelledby={headingId}
      data-slot="chat-pane"
      data-connection={connection}
      data-state={unreadable ? 'unreadable' : readOnly ? 'read-only' : 'ready'}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-2">
        <MessagesSquare aria-hidden className="size-4 text-muted-foreground" />
        <h2 id={headingId} ref={heading} tabIndex={-1} className="text-sm font-semibold outline-none">
          {t('chat.title')}
        </h2>
        <Button variant="ghost" size="icon-sm" className="ms-auto" aria-label={t('chat.close')} title={t('chat.close')} onClick={onClose} data-slot="chat-close">
          <X aria-hidden />
        </Button>
      </div>

      {connection === 'alone' && !unreadable ? (
        <p className="flex items-start gap-1.5 border-b px-3 py-2 text-xs text-muted-foreground" data-slot="chat-connection-note" data-connection="alone">
          <HardDrive aria-hidden className="mt-px size-3.5 shrink-0" />
          {t('chat.connection.alone')}
        </p>
      ) : connection === 'waiting' && !unreadable ? (
        <p className="flex items-start gap-1.5 border-b bg-amber-500/10 px-3 py-2 text-xs text-foreground" data-slot="chat-connection-note" data-connection="waiting">
          <CloudOff aria-hidden className="mt-px size-3.5 shrink-0" />
          {readOnly ? t('chat.connection.waitingViewer') : t('chat.connection.waiting')}
        </p>
      ) : null}

      {unreadable ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1 p-4 text-sm" data-slot="chat-unreadable">
          <p className="font-medium">{t('chat.unreadable.title')}</p>
          <p className="text-muted-foreground">{t('chat.unreadable.body')}</p>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            ref={scroller}
            role="log"
            // Announcements go through the one status line below, so one's own posts and older pages are never read out.
            aria-live="off"
            aria-label={t('chat.listLabel')}
            tabIndex={0}
            onScroll={onScroll}
            data-slot="chat-log"
            data-count={messages.length}
            data-shown={visible.length}
            className="h-full overflow-y-auto px-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            {start > 0 ? (
              <div className="flex justify-center pb-2">
                <Button variant="ghost" size="sm" onClick={loadEarlier} data-slot="chat-earlier">
                  {t('chat.earlier', { count: Math.min(start, 50) })}
                </Button>
              </div>
            ) : null}
            {empty ? (
              <div className="flex flex-col gap-1 py-6 text-center text-sm text-muted-foreground" data-slot="chat-empty">
                <p>{t('chat.empty')}</p>
                <p className="text-xs">{readOnly ? t('chat.emptyHintViewer') : t('chat.emptyHint')}</p>
              </div>
            ) : (
              days.map((day) => {
                const label = dayLabel(day.at, today, language, timeZone);
                return (
                  <div key={day.key} data-slot="chat-day" data-day={day.key} className="flex flex-col gap-3 pb-3">
                    <h3 className="sticky top-0 z-10 bg-background py-1 text-center text-xs font-medium text-muted-foreground">
                      {label.kind === 'today' ? t('chat.today') : label.kind === 'yesterday' ? t('chat.yesterday') : label.text}
                    </h3>
                    <ol className="flex flex-col gap-3">
                      {day.groups.map((g) => (
                        <Group
                          key={g.key}
                          group={g}
                          name={nameOf(g.authorName)}
                          me={me}
                          canWrite={canWrite}
                          editing={editing}
                          actions={actions}
                          language={language}
                          timeZone={timeZone}
                          math={math}
                        />
                      ))}
                    </ol>
                  </div>
                );
              })
            )}
          </div>
          {newBelow ? (
            <Button size="sm" className="absolute bottom-2 left-1/2 -translate-x-1/2 shadow-md" onClick={toBottom} data-slot="chat-new-below">
              <ArrowDown aria-hidden />
              {t('chat.newBelow')}
            </Button>
          ) : null}
        </div>
      )}

      {readOnly ? (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground" data-slot="chat-read-only">
          {t('chat.readOnly')}
        </p>
      ) : unreadable ? null : (
        <Composer box={box} initial={initialDraft} onPost={post} refusal={refusal} onDraftChange={() => (refusal?.reason === 'too-long' || refusal?.reason === 'empty' ? setRefusal(null) : null)} />
      )}

      <p role="status" aria-live="polite" className="sr-only" data-slot="chat-announce">
        {announcement}
      </p>

      <AlertDialog open={confirm !== null} onOpenChange={(o) => (o ? null : setConfirm(null))}>
        {confirm ? (
          <AlertDialogContent data-slot="chat-confirm-delete" finalFocus={box}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('chat.delete.title')}</AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {confirmOwn ? t('chat.delete.bodyOwn') : t('chat.delete.body', { author: confirmName })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                data-slot="chat-confirm-delete-action"
                onClick={() => {
                  const m = confirm;
                  setConfirm(null);
                  act(() => chat.remove(m.id));
                  if (editing === m.id) setEditing(null);
                }}
              >
                {t('chat.delete.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </section>
  );
}

interface MessageActions {
  edit(id: string): void;
  cancelEdit(): void;
  saveEdit(id: string, text: string): void;
  remove(message: ChatMessage): void;
}

interface GroupProps {
  group: ChatGroup;
  name: string;
  me: string;
  canWrite: boolean;
  editing: string | null;
  actions: MessageActions;
  language: string;
  timeZone: string | undefined;
  math: MathLoader | undefined;
}

/** One author's run of messages: the name and the first time once, then each message. */
const Group = memo(function Group({ group, name, me, canWrite, editing, actions, language, timeZone, math }: GroupProps) {
  const own = group.authorId === me;
  return (
    <li data-slot="chat-group" data-author={group.authorId} data-own={own} className="flex gap-2">
      <span aria-hidden className="mt-1.5 inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: safeColor(presenceColor(group.authorId || group.authorName)) }} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-sm font-medium" data-slot="chat-author">
            <bdi>{name}</bdi>
          </span>
          <time dateTime={new Date(group.at).toISOString()} className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {timeLabel(group.at, language, timeZone)}
          </time>
        </p>
        <ol className="flex flex-col gap-1">
          {group.messages.map((m, i) => (
            <Message
              key={m.id}
              message={m}
              first={i === 0}
              name={name}
              own={own}
              canEdit={canWrite && own}
              canDelete={canWrite}
              editing={editing === m.id}
              actions={actions}
              time={timeLabel(m.at, language, timeZone)}
              math={math}
            />
          ))}
        </ol>
      </div>
    </li>
  );
});

interface MessageProps {
  message: ChatMessage;
  first: boolean;
  name: string;
  own: boolean;
  canEdit: boolean;
  canDelete: boolean;
  editing: boolean;
  actions: MessageActions;
  time: string;
  math: MathLoader | undefined;
}

function Message({ message, first, name, own, canEdit, canDelete, editing, actions, time, math }: MessageProps) {
  const t = useT('editor');
  const edited = message.editedAt !== null;
  return (
    <li
      data-slot="chat-message"
      data-message-id={message.id}
      data-own={own}
      data-edited={edited}
      className="group/message flex min-w-0 flex-col gap-0.5"
    >
      {/* Who and when, for a screen reader, on the messages after a group's first (whose heading line says it). */}
      {first ? null : (
        <span className="sr-only">
          {name}, {time}:
        </span>
      )}
      {editing ? (
        <EditBox initial={message.text} onCancel={actions.cancelEdit} onSave={(text) => actions.saveEdit(message.id, text)} />
      ) : (
        <MessageText text={message.text} math={math} />
      )}
      {edited || canEdit || canDelete ? (
        <div className="flex min-h-6 items-center gap-1">
          {edited ? (
            <span className="text-xs text-muted-foreground" data-slot="chat-edited">
              ({t('chat.edited')})
            </span>
          ) : null}
          {!editing && (canEdit || canDelete) ? (
            <span className="ms-auto flex items-center gap-0.5">
              {canEdit ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('chat.message.editLabel', { time })}
                  title={t('chat.message.editLabel', { time })}
                  onClick={() => actions.edit(message.id)}
                  data-slot="chat-edit"
                >
                  <Pencil aria-hidden />
                </Button>
              ) : null}
              {canDelete ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={own ? t('chat.message.deleteOwnLabel', { time }) : t('chat.message.deleteLabel', { author: name, time })}
                  title={own ? t('chat.message.deleteOwnLabel', { time }) : t('chat.message.deleteLabel', { author: name, time })}
                  onClick={() => actions.remove(message)}
                  data-slot="chat-delete"
                >
                  <Trash2 aria-hidden />
                </Button>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** A message's text, from chatSegments; a long one cut, with a way to read all of it. */
function MessageText({ text, math }: { text: string; math: MathLoader | undefined }) {
  const t = useT('editor');
  const [open, setOpen] = useState(false);
  const id = useId();
  const all = useMemo(() => chatSegments(text), [text]);
  const cut = useMemo(() => cutSegments(all, CHAT_PREVIEW), [all]);
  const segments = open ? all : cut.segments;
  return (
    <>
      <div id={id} dir="auto" data-slot="chat-text" className="text-sm break-words whitespace-pre-wrap wrap-anywhere">
        <ChatText segments={segments} math={math} />
        {cut.cut && !open ? '…' : null}
      </div>
      {cut.cut ? (
        <Button variant="link" size="xs" className="h-auto w-fit px-0" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} data-slot="chat-show-all">
          {open ? t('chat.showLess') : t('chat.showAll')}
        </Button>
      ) : null}
    </>
  );
}

function EditBox({ initial, onCancel, onSave }: { initial: string; onCancel(): void; onSave(text: string): void }) {
  const t = useT('editor');
  const id = useId();
  const [value, setValue] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const over = counter(value.length).over;
  return (
    <form
      className="flex flex-col gap-1.5"
      data-slot="chat-edit-box"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value);
      }}
    >
      <Label htmlFor={id} className="text-xs">
        {t('chat.message.editBox')}
      </Label>
      <Textarea
        id={id}
        ref={box}
        value={value}
        aria-invalid={over > 0 || undefined}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (sendsOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
            e.preventDefault();
            onSave(value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        className="max-h-48 min-h-12 text-sm"
      />
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} data-slot="chat-edit-cancel">
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={value.trim() === '' || over > 0} data-slot="chat-edit-save">
          {t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}

/** The text box: Enter sends, Shift+Enter breaks the line, nothing is sent while an input method composes. */
function Composer({
  box,
  initial,
  onPost,
  refusal,
  onDraftChange,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  initial: string;
  onPost(text: string): boolean;
  refusal: { reason: Refusal; length: number } | null;
  onDraftChange(): void;
}) {
  const t = useT('editor');
  const id = useId();
  const [draft, setDraft] = useState(initial);
  const count = counter(draft.length);
  const blank = draft.trim() === '';
  const send = () => {
    if (blank || count.over > 0) {
      box.current?.focus();
      return;
    }
    if (onPost(draft)) setDraft('');
    box.current?.focus();
  };
  const describedBy = [`${id}-hint`, count.show ? `${id}-count` : null, refusal ? `${id}-refusal` : null].filter((x) => x !== null).join(' ');
  return (
    <form
      className="flex shrink-0 flex-col gap-1.5 border-t p-2"
      data-slot="chat-composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <Label htmlFor={id} className="sr-only">
        {t('chat.composer.label')}
      </Label>
      <div className="flex items-end gap-1.5">
        <Textarea
          id={id}
          ref={box}
          value={draft}
          rows={1}
          placeholder={t('chat.composer.placeholder')}
          aria-describedby={describedBy}
          aria-invalid={count.over > 0 || undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            onDraftChange();
          }}
          onKeyDown={(e) => {
            if (sendsOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
              e.preventDefault();
              send();
            }
          }}
          className="max-h-40 min-h-9 resize-none text-sm"
          data-slot="chat-input"
        />
        <Button type="submit" size="icon-sm" aria-label={t('chat.composer.send')} title={t('chat.composer.send')} disabled={blank || count.over > 0} data-slot="chat-send">
          <Send aria-hidden />
        </Button>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {t('chat.composer.hint')}
        </p>
        {count.show ? (
          <p id={`${id}-count`} className={cn('text-xs tabular-nums', count.over > 0 ? 'font-medium text-destructive' : 'text-muted-foreground')} data-slot="chat-count" data-length={draft.length} data-over={count.over > 0}>
            {count.over > 0
              ? t('chat.composer.over', { count: count.over, max: MAX_CHAT_MESSAGE_LENGTH })
              : t('chat.composer.count', { count: draft.length, max: MAX_CHAT_MESSAGE_LENGTH })}
          </p>
        ) : null}
      </div>
      {refusal ? (
        <p id={`${id}-refusal`} role="alert" className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive" data-slot="chat-refusal" data-reason={refusal.reason}>
          <RefusalText refusal={refusal} />
        </p>
      ) : null}
    </form>
  );
}

function RefusalText({ refusal }: { refusal: { reason: Refusal; length: number } }) {
  const t = useT('editor');
  switch (refusal.reason) {
    case 'empty':
      return t('chat.refused.empty');
    case 'too-long':
      return t('chat.refused.tooLong', { max: MAX_CHAT_MESSAGE_LENGTH, count: refusal.length });
    case 'too-fast':
      return t('chat.refused.tooFast');
    case 'unreadable':
      return t('chat.refused.unreadable');
    case 'read-only':
      return t('chat.refused.readOnly');
    case 'not-own':
      return t('chat.refused.notOwn');
    case 'other':
      return t('chat.refused.other');
  }
}
