// The review panel's model (comments and track changes, M4b), in plain
// TypeScript: what the panel shows and in which order, the counts of the file
// tree, the selection shared by the panel and the editor, and the range of a
// comment being written. The screen is ReviewPanel.tsx; it is tested as stories
// and end to end (tests/e2e/70 to 79), this file by apps/web/test/review.test.ts.
import type { TextRange } from '@core/domain';
import type { CommentMessage, CommentThread, FileTrackedChange, ProjectReview } from '@core/application';
import type { ReviewMark, ReviewMarksSource } from '@lib/editor';

/** Items drawn at first, and added per "Show more". */
export const PAGE_SIZE = 50;
/** A comment longer than this many characters is cut, with a way to read all of it. */
export const MESSAGE_PREVIEW = 600;
/** A suggestion's text longer than this is cut, with a way to read all of it. */
export const CHANGE_PREVIEW = 300;

// ---------------------------------------------------------------------------
// What the panel shows

/** A thread as the panel draws it: everything but where it is. */
export interface ThreadView {
  kind: 'thread';
  id: string;
  detached: boolean;
  quote: string;
  resolved: boolean;
  messages: readonly CommentMessage[];
}

/** A suggestion as the panel draws it: its kind, author, time and text (an insertion's current text). */
export interface ChangeView {
  kind: 'insert' | 'delete';
  id: string;
  author: string;
  at: number;
  text: string;
  /** A deletion cut from another author's pending insertion: that author. */
  cutFrom: string | null;
}

export type ItemView = ThreadView | ChangeView;

export interface ReviewSnapshot {
  /** The file whose items are listed; null when no text file is open. */
  path: string | null;
  tracking: boolean;
  /** Open threads on text, and suggestions, interleaved in text order. */
  open: readonly ItemView[];
  /** Open threads whose text is gone. */
  detached: readonly ThreadView[];
  /** Resolved threads, in text order, detached ones last. */
  resolved: readonly ThreadView[];
  /** Suggestions in the file (what accept all and reject all act on). */
  changeCount: number;
  /** Open threads plus suggestions per file, for files that have any. */
  counts: ReadonlyMap<string, number>;
  /** Every thread and suggestion id of the project. */
  ids: ReadonlySet<string>;
  /** Resolved thread ids of the project (their marks are not drawn). */
  resolvedIds: ReadonlySet<string>;
  /** Messages by other people that arrived since the file's items were first read, newest last. Grows by `arrivalSeq`. */
  arrival: Arrival | null;
}

export interface Arrival {
  seq: number;
  kind: 'comment' | 'reply';
  author: string;
  text: string;
}

const sameMessages = (a: readonly CommentMessage[], b: readonly CommentMessage[]) =>
  a.length === b.length && a.every((m, i) => {
    const n = b[i];
    return n !== undefined && m.id === n.id && m.text === n.text && m.edited === n.edited && m.author === n.author && m.at === n.at;
  });

function sameView(a: ItemView, b: ItemView): boolean {
  if (a.kind === 'thread' || b.kind === 'thread') {
    return a.kind === 'thread' && b.kind === 'thread' && a.id === b.id && a.detached === b.detached && a.quote === b.quote && a.resolved === b.resolved && sameMessages(a.messages, b.messages);
  }
  return a.kind === b.kind && a.id === b.id && a.author === b.author && a.at === b.at && a.text === b.text && a.cutFrom === b.cutFrom;
}

function threadView(t: CommentThread): ThreadView {
  return { kind: 'thread', id: t.id, detached: t.range === null, quote: t.quote, resolved: t.resolved, messages: t.messages };
}

function changeView(c: FileTrackedChange, text: string): ChangeView {
  if (c.kind === 'insert') return { kind: 'insert', id: c.id, author: c.author, at: c.at, text: text.slice(c.range.from, c.range.to), cutFrom: null };
  return { kind: 'delete', id: c.id, author: c.author, at: c.at, text: c.text, cutFrom: c.insertion?.author ?? null };
}

/**
 * A file's items in the panel's sections. Open items are in text order, a
 * thread and a suggestion at one position in the order the editor reaches
 * them (a deletion first, as its widget comes before the text).
 */
export function sections(threads: readonly CommentThread[], changes: readonly FileTrackedChange[], text: string) {
  const positioned: { at: number; rank: number; order: number; view: ItemView }[] = [];
  const detached: ThreadView[] = [];
  const resolved: ThreadView[] = [];
  let order = 0;
  for (const t of threads) {
    if (t.resolved) resolved.push(threadView(t));
    else if (t.range === null) detached.push(threadView(t));
    else positioned.push({ at: t.range.from, rank: 1, order: order++, view: threadView(t) });
  }
  for (const c of changes) {
    positioned.push({ at: c.kind === 'insert' ? c.range.from : c.position, rank: c.kind === 'delete' ? 0 : 1, order: order++, view: changeView(c, text) });
  }
  positioned.sort((a, b) => a.at - b.at || a.rank - b.rank || a.order - b.order);
  return { open: positioned.map((p) => p.view), detached, resolved };
}

/** Open threads plus suggestions per file, for the files that have any. */
export function countsByFile(threads: readonly CommentThread[], changes: readonly FileTrackedChange[]): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (path: string) => counts.set(path, (counts.get(path) ?? 0) + 1);
  for (const t of threads) if (!t.resolved) add(t.path);
  for (const c of changes) add(c.path);
  return counts;
}

const sameCounts = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((k) => b.has(k));

/** `next`, with each item that looks the same as before replaced by the earlier object (so a memoized item does not draw again). */
function reuse<T extends ItemView>(previous: ReadonlyMap<string, ItemView>, next: readonly T[]): T[] {
  return next.map((v) => {
    const old = previous.get(v.id);
    return old && sameView(old, v) ? (old as T) : v;
  });
}

const sameList = (a: readonly ItemView[], b: readonly ItemView[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export type Schedule = (run: () => void) => () => void;
const nextFrame: Schedule = (run) => {
  const timer = setTimeout(run, 16);
  return () => clearTimeout(timer);
};

/**
 * The review of a session as snapshots for the screen. Reading is coalesced: a
 * burst of changes (typing moves every range after the cursor) is read once,
 * on the next frame, and items that look the same keep their objects, so a
 * long panel does not draw again on every keystroke. Listens to the session
 * only while someone is subscribed.
 */
export class ReviewFeed {
  private snapshot: ReviewSnapshot;
  private readonly listeners = new Set<() => void>();
  private off: (() => void) | null = null;
  private cancel: (() => void) | null = null;
  private path: string | null = null;
  /** Message ids of the file's threads already seen; null until the file was first read. */
  private seen: Set<string> | null = null;
  private seq = 0;

  constructor(
    private readonly review: ProjectReview,
    private readonly document: { readText(path: string): string },
    private readonly me: () => string,
    private readonly schedule: Schedule = nextFrame,
  ) {
    this.snapshot = this.read(null);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.off) {
      this.off = this.review.onChange(() => this.later());
      this.refresh();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.off?.();
        this.off = null;
        this.cancel?.();
        this.cancel = null;
      }
    };
  };

  readonly getSnapshot = (): ReviewSnapshot => this.snapshot;

  /** The file whose items are listed. */
  setPath(path: string | null): void {
    if (path === this.path) return;
    this.path = path;
    this.seen = null;
    this.refresh();
  }

  /** Reads now (after a change made here, so the panel shows it at once). */
  refresh(): void {
    this.cancel?.();
    this.cancel = null;
    const next = this.read(this.snapshot);
    if (next === this.snapshot) return;
    this.snapshot = next;
    for (const l of [...this.listeners]) l();
  }

  private later(): void {
    if (this.cancel) return;
    this.cancel = this.schedule(() => {
      this.cancel = null;
      this.refresh();
    });
  }

  private read(previous: ReviewSnapshot | null): ReviewSnapshot {
    const review = this.review;
    const allThreads = review.threads();
    const allChanges = review.changes();
    const path = this.path;
    let text = '';
    let threads: readonly CommentThread[] = [];
    let changes: readonly FileTrackedChange[] = [];
    if (path !== null) {
      try {
        text = this.document.readText(path);
        threads = allThreads.filter((t) => t.path === path);
        changes = allChanges.filter((c) => c.path === path);
      } catch {
        // Not a text file (any more): nothing to list.
      }
    }
    const s = sections(threads, changes, text);
    const byId = new Map<string, ItemView>();
    if (previous && previous.path === path) for (const v of [...previous.open, ...previous.detached, ...previous.resolved]) byId.set(v.id, v);
    const open = reuse(byId, s.open);
    const detached = reuse(byId, s.detached);
    const resolved = reuse(byId, s.resolved);
    const counts = countsByFile(allThreads, allChanges);
    const ids = new Set<string>([...allThreads.map((t) => t.id), ...allChanges.map((c) => c.id)]);
    const resolvedIds = new Set(allThreads.filter((t) => t.resolved).map((t) => t.id));

    // Other people's new messages in this file: announced politely by the panel.
    let arrival = previous?.path === path ? (previous?.arrival ?? null) : null;
    const messages = threads.flatMap((t) => t.messages.map((m, i) => ({ m, first: i === 0 })));
    if (this.seen === null) {
      this.seen = new Set(messages.map(({ m }) => m.id));
    } else {
      const me = this.me();
      for (const { m, first } of messages) {
        if (this.seen.has(m.id)) continue;
        this.seen.add(m.id);
        if (m.author !== me) arrival = { seq: ++this.seq, kind: first ? 'comment' : 'reply', author: m.author, text: m.text };
      }
    }

    const tracking = review.isTracking();
    if (
      previous &&
      previous.path === path &&
      previous.tracking === tracking &&
      previous.changeCount === changes.length &&
      previous.arrival === arrival &&
      sameList(previous.open, open) &&
      sameList(previous.detached, detached) &&
      sameList(previous.resolved, resolved) &&
      sameCounts(previous.counts, counts) &&
      sameSet(previous.ids, ids) &&
      sameSet(previous.resolvedIds, resolvedIds)
    ) {
      return previous;
    }
    return {
      path,
      tracking,
      open,
      detached,
      resolved,
      changeCount: changes.length,
      counts: previous && sameCounts(previous.counts, counts) ? previous.counts : counts,
      ids,
      resolvedIds: previous && sameSet(previous.resolvedIds, resolvedIds) ? previous.resolvedIds : resolvedIds,
      arrival,
    };
  }
}

// ---------------------------------------------------------------------------
// The panel's confirmations

/**
 * What a confirmation dialog of the panel asks: accept or reject all of a
 * file's suggestions, or delete a thread. It keeps what it showed (the
 * suggestions listed, the thread's messages), because a collaborator's update
 * can arrive while it is open. `changed`: it was shown again for that reason.
 */
export type Confirm =
  | { kind: 'accept-all' | 'reject-all'; path: string; count: number; ids: ReadonlySet<string>; changed: boolean }
  | { kind: 'thread'; thread: ThreadView; changed: boolean };

/** The dialog for accepting or rejecting every suggestion of the file `snapshot` lists. */
export function confirmAll(kind: 'accept-all' | 'reject-all', path: string, snapshot: ReviewSnapshot): Confirm {
  const ids = new Set(snapshot.open.filter((v) => v.kind !== 'thread').map((v) => v.id));
  return { kind, path, count: ids.size, ids, changed: false };
}

/** The dialog for deleting `thread`, as the panel shows it. */
export function confirmThread(thread: ThreadView): Confirm {
  return { kind: 'thread', thread, changed: false };
}

/**
 * What confirming did. `done`: `count` suggestions accepted or rejected (0 for
 * a thread). `changed`: nothing was done, because something the dialog did not
 * show arrived while it was open; `confirm` is the dialog to show instead.
 */
export type Confirmed = { kind: 'done'; count: number } | { kind: 'changed'; confirm: Confirm };

/**
 * Does what the dialog `c` asked, once the user confirmed it, but only to what
 * it showed: a suggestion or a reply a collaborator added while it was open
 * was never seen, and accepting, rejecting and deleting cannot be undone. Then
 * nothing changes and the dialog is shown again with what is there now. What
 * was shown and is gone since (a collaborator acted on it) is no reason to stop.
 * Throws as the review does.
 */
export function confirmed(review: ProjectReview, c: Confirm): Confirmed {
  if (c.kind === 'thread') {
    const now = review.threads().find((t) => t.id === c.thread.id);
    const seen = new Set(c.thread.messages.map((m) => m.id));
    if (now && now.messages.some((m) => !seen.has(m.id))) return { kind: 'changed', confirm: { kind: 'thread', thread: threadView(now), changed: true } };
    review.deleteThread(c.thread.id);
    return { kind: 'done', count: 0 };
  }
  const now = review.changes(c.path).map((x) => x.id);
  if (now.some((id) => !c.ids.has(id))) return { kind: 'changed', confirm: { kind: c.kind, path: c.path, count: now.length, ids: new Set(now), changed: true } };
  // Everything listed now was shown: all of it, and nothing else, in one change.
  return { kind: 'done', count: c.kind === 'accept-all' ? review.acceptAll(c.path) : review.rejectAll(c.path) };
}

// ---------------------------------------------------------------------------
// The selection, shared by the panel and the editor

export interface Selected {
  id: string | null;
  /** Where it was selected: the panel scrolls to an item selected in the editor, and the other way round. */
  from: 'panel' | 'editor' | null;
}

const NOTHING: Selected = { id: null, from: null };

/**
 * The thread or suggestion selected in the panel or reached in the editor, and
 * the marks given to the editors: the selected one `active`, resolved threads
 * left out (they are done; the panel still lists them).
 */
export class ReviewSelection {
  private current: Selected = NOTHING;
  private hidden: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly get = (): Selected => this.current;

  select(id: string | null, from: 'panel' | 'editor'): void {
    if (id === this.current.id && from === this.current.from) return;
    this.current = id === null ? NOTHING : { id, from };
    this.notify();
  }

  /** Clears the selection when its item is gone (accepted, deleted here or by someone else). */
  keepOnly(ids: ReadonlySet<string>): void {
    if (this.current.id !== null && !ids.has(this.current.id)) {
      this.current = NOTHING;
      this.notify();
    }
  }

  /** Thread ids whose marks are not drawn. */
  setHidden(ids: ReadonlySet<string>): void {
    if (sameSet(ids, this.hidden)) return;
    this.hidden = ids;
    this.notify();
  }

  /** `source` with the selection applied. marks() returns the same array while nothing changed. */
  marks(source: ReviewMarksSource): ReviewMarksSource {
    let base: readonly ReviewMark[] | null = null;
    let id: string | null = null;
    let hidden: ReadonlySet<string> | null = null;
    let out: readonly ReviewMark[] = [];
    return {
      marks: () => {
        const now = source.marks();
        if (now === base && id === this.current.id && hidden === this.hidden) return out;
        base = now;
        id = this.current.id;
        hidden = this.hidden;
        const shown = hidden.size === 0 ? now : now.filter((m) => !(m.kind === 'comment' && this.hidden.has(m.id)));
        out = id === null || !shown.some((m) => m.id === id) ? shown : shown.map((m) => (m.id === id ? { ...m, active: true } : m));
        return out;
      },
      onChange: (listener) => {
        const a = source.onChange(listener);
        const b = this.subscribe(listener);
        return () => {
          a();
          b();
        };
      },
    };
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }
}

// ---------------------------------------------------------------------------
// A new comment, written before it exists

/**
 * Where `range` is after the text changed from `before` to `after`: the text
 * outside the changed stretch (the common start and end) keeps its place; the
 * part of the range inside the changed stretch is gone. Null when nothing of
 * the range is left.
 */
export function mapRange(range: TextRange, before: string, after: string): TextRange | null {
  if (before === after) return range.from < range.to ? range : null;
  const max = Math.min(before.length, after.length);
  let start = 0;
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  // [start, oldEnd) of `before` became [start, newEnd) of `after`.
  const oldEnd = before.length - end;
  const newEnd = after.length - end;
  const delta = after.length - before.length;
  // Text typed exactly at either edge of the range stays outside it; the part of
  // the range inside a removed or replaced stretch is gone.
  const from = range.from < start ? range.from : range.from >= oldEnd ? range.from + delta : newEnd;
  const to = range.to <= start ? range.to : range.to >= oldEnd ? range.to + delta : start;
  return from < to ? { from, to } : null;
}

export interface Draft {
  path: string;
  /** Null: the text it was on is gone (deleted here or by a collaborator). */
  range: TextRange | null;
  /** The text it was started on, as shown above the box. */
  quote: string;
  /** The file's text when the range was last placed, to follow it through changes. */
  base: string;
}

/** A new draft on `range` of `text`, or the same draft (its words kept) placed on new text. */
export function draftOn(path: string, range: TextRange, text: string): Draft {
  return { path, range, quote: text.slice(range.from, range.to), base: text };
}

/** The draft after the file's text became `text`. */
export function followDraft(draft: Draft, text: string): Draft {
  if (text === draft.base) return draft;
  const range = draft.range === null ? null : mapRange(draft.range, draft.base, text);
  return { ...draft, range, base: text };
}

export interface DraftState extends Draft {
  /** What the user has typed so far. */
  words: string;
  /** Counts the times the box was (re)placed on a selection. */
  placed: number;
  /** The box takes the focus once after it was placed. */
  focus: boolean;
}

/**
 * The one comment being written in the workspace. Started from the editor
 * (onAddComment); started again on other text, it keeps its words. While it is
 * open it follows the file's text (follow), and when its text is gone it stays,
 * with its words, until it is posted on new text or cancelled.
 */
export class DraftStore {
  private draft: DraftState | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly get = (): DraftState | null => this.draft;

  start(path: string, range: TextRange, text: string): void {
    const words = this.draft?.words ?? '';
    this.set({ ...draftOn(path, range, text), words, placed: (this.draft?.placed ?? 0) + 1, focus: true });
  }

  /** The box took the focus (nobody needs telling). */
  focused(): void {
    if (this.draft?.focus) this.draft = { ...this.draft, focus: false };
  }

  setWords(words: string): void {
    if (this.draft && this.draft.words !== words) this.set({ ...this.draft, words });
  }

  /** The file's text is now `text` (null: the file is gone). */
  follow(text: string | null): void {
    const d = this.draft;
    if (!d) return;
    if (text === null) {
      if (d.range !== null) this.set({ ...d, range: null });
      return;
    }
    const next = followDraft(d, text);
    if (next !== d) this.set({ ...d, ...next });
  }

  clear(): void {
    if (this.draft) this.set(null);
  }

  private set(draft: DraftState | null): void {
    this.draft = draft;
    for (const l of [...this.listeners]) l();
  }
}

// ---------------------------------------------------------------------------
// Long texts, dates

/** The first `max` characters (code points) of `text`, and whether it was cut. */
export function preview(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const points = Array.from(text);
  return points.length > max ? { text: points.slice(0, max).join(''), cut: true } : { text, cut: false };
}

function dayKey(at: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** When a message or suggestion was written: today's time, yesterday and the time, or the date and time. */
export function when(at: number, now: number, language: string, timeZone?: string): { kind: 'today' | 'yesterday' | 'date'; text: string } {
  const day = dayKey(at, timeZone);
  if (day === dayKey(now, timeZone)) return { kind: 'today', text: new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at) };
  if (day === dayKey(now - 24 * 3600 * 1000, timeZone)) return { kind: 'yesterday', text: new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at) };
  return { kind: 'date', text: new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(at) };
}
