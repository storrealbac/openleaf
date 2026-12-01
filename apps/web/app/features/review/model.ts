import type { TextRange } from '@core/domain';
import type { CommentMessage, CommentThread, FileTrackedChange, ProjectReview } from '@core/application';
import type { ReviewMark, ReviewMarksSource } from '@lib/editor';

export const PAGE_SIZE = 50;
export const MESSAGE_PREVIEW = 600;
export const CHANGE_PREVIEW = 300;

export interface ThreadView {
  kind: 'thread';
  id: string;
  detached: boolean;
  quote: string;
  resolved: boolean;
  messages: readonly CommentMessage[];
}

export interface ChangeView {
  kind: 'insert' | 'delete';
  id: string;
  author: string;
  at: number;
  text: string;
  cutFrom: string | null;
}

export type ItemView = ThreadView | ChangeView;

export interface ReviewSnapshot {
  path: string | null;
  tracking: boolean;
  open: readonly ItemView[];
  detached: readonly ThreadView[];
  resolved: readonly ThreadView[];
  changeCount: number;
  counts: ReadonlyMap<string, number>;
  ids: ReadonlySet<string>;
  resolvedIds: ReadonlySet<string>;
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

export function countsByFile(threads: readonly CommentThread[], changes: readonly FileTrackedChange[]): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (path: string) => counts.set(path, (counts.get(path) ?? 0) + 1);
  for (const t of threads) if (!t.resolved) add(t.path);
  for (const c of changes) add(c.path);
  return counts;
}

const sameCounts = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((k) => b.has(k));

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

export class ReviewFeed {
  private snapshot: ReviewSnapshot;
  private readonly listeners = new Set<() => void>();
  private off: (() => void) | null = null;
  private cancel: (() => void) | null = null;
  private path: string | null = null;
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

  setPath(path: string | null): void {
    if (path === this.path) return;
    this.path = path;
    this.seen = null;
    this.refresh();
  }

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
      } catch {}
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

export type Confirm =
  | { kind: 'accept-all' | 'reject-all'; path: string; count: number; ids: ReadonlySet<string>; changed: boolean }
  | { kind: 'thread'; thread: ThreadView; changed: boolean };

export function confirmAll(kind: 'accept-all' | 'reject-all', path: string, snapshot: ReviewSnapshot): Confirm {
  const ids = new Set(snapshot.open.filter((v) => v.kind !== 'thread').map((v) => v.id));
  return { kind, path, count: ids.size, ids, changed: false };
}

export function confirmThread(thread: ThreadView): Confirm {
  return { kind: 'thread', thread, changed: false };
}

export type Confirmed = { kind: 'done'; count: number } | { kind: 'changed'; confirm: Confirm };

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
  return { kind: 'done', count: c.kind === 'accept-all' ? review.acceptAll(c.path) : review.rejectAll(c.path) };
}

export interface Selected {
  id: string | null;
  from: 'panel' | 'editor' | null;
}

const NOTHING: Selected = { id: null, from: null };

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

  keepOnly(ids: ReadonlySet<string>): void {
    if (this.current.id !== null && !ids.has(this.current.id)) {
      this.current = NOTHING;
      this.notify();
    }
  }

  setHidden(ids: ReadonlySet<string>): void {
    if (sameSet(ids, this.hidden)) return;
    this.hidden = ids;
    this.notify();
  }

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

export function mapRange(range: TextRange, before: string, after: string): TextRange | null {
  if (before === after) return range.from < range.to ? range : null;
  const max = Math.min(before.length, after.length);
  let start = 0;
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  const oldEnd = before.length - end;
  const newEnd = after.length - end;
  const delta = after.length - before.length;
  const from = range.from < start ? range.from : range.from >= oldEnd ? range.from + delta : newEnd;
  const to = range.to <= start ? range.to : range.to >= oldEnd ? range.to + delta : start;
  return from < to ? { from, to } : null;
}

export interface Draft {
  path: string;
  range: TextRange | null;
  quote: string;
  base: string;
}

export function draftOn(path: string, range: TextRange, text: string): Draft {
  return { path, range, quote: text.slice(range.from, range.to), base: text };
}

export function followDraft(draft: Draft, text: string): Draft {
  if (text === draft.base) return draft;
  const range = draft.range === null ? null : mapRange(draft.range, draft.base, text);
  return { ...draft, range, base: text };
}

export interface DraftState extends Draft {
  words: string;
  placed: number;
  focus: boolean;
}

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

  focused(): void {
    if (this.draft?.focus) this.draft = { ...this.draft, focus: false };
  }

  setWords(words: string): void {
    if (this.draft && this.draft.words !== words) this.set({ ...this.draft, words });
  }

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

export function preview(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const points = Array.from(text);
  return points.length > max ? { text: points.slice(0, max).join(''), cut: true } : { text, cut: false };
}

function dayKey(at: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function when(at: number, now: number, language: string, timeZone?: string): { kind: 'today' | 'yesterday' | 'date'; text: string } {
  const day = dayKey(at, timeZone);
  if (day === dayKey(now, timeZone)) return { kind: 'today', text: new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at) };
  if (day === dayKey(now - 24 * 3600 * 1000, timeZone)) return { kind: 'yesterday', text: new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at) };
  return { kind: 'date', text: new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(at) };
}
