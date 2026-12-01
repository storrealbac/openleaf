// The review section of the in-memory ProjectDocument (memory-project-document.ts).
//
// Records are slots of their own, keyed and stamped like the document's other
// slots, so they merge one by one:
//   `t:<thread>`            a thread: its file id, anchors, quote, resolved
//   `m:<thread>:<message>`  a message of a thread
//   `c:<change>`            a suggestion: its file id and anchors (or the ids of its deleted characters)
//   `tracking`              the switch
// A removed record is a slot with value null, and a removal beats any write
// whatever their stamps (a deleted thread stays deleted when a reply crosses
// it). Records name the file by id, so they follow renames. Anchors name
// characters of the file's anchored text (memory-anchors.ts).
import {
  MAX_COMMENT_LENGTH,
  MAX_DELETED_TEXT_LENGTH,
  MAX_NAME_LENGTH,
  MAX_QUOTE_LENGTH,
  cutText,
  trackEdit,
  type CutFrom,
  type TextEdit,
  type TextRange,
  type TrackOp,
  type TrackedChange,
} from '@core/domain';
import type { CommentMessage, CommentThread, DocumentReview, FileTrackedChange } from '../ports/project-document';
import { Anchors, bury, insertTombstones, revive, type El } from './memory-anchors';

export type ThreadValue = { t: 'thread'; file: string; start: string; end: string; quote: string; resolved: boolean };
export type MessageValue = { t: 'message'; thread: string; author: string; at: number; text: string; edited: boolean };
export type InsertValue = { t: 'insert'; file: string; author: string; at: number; start: string; end: string };
export type DeleteValue = { t: 'delete'; file: string; author: string; at: number; els: string[]; text: string; insertion?: CutFrom };
export type SwitchValue = { t: 'tracking'; on: boolean };
export type ReviewValue = ThreadValue | MessageValue | InsertValue | DeleteValue | SwitchValue;

/** What the review needs from its document. */
export interface ReviewHost {
  /** The id and anchored text of the text file at `path`, or null. */
  textFile(path: string): { id: string; els: readonly El[] } | null;
  /** The anchored text of the live file with this id, and its path; null when no live text file has it. */
  fileById(id: string): { path: string; els: readonly El[] } | null;
  /** Replaces the anchored text of the file at `path` (its text follows), as a local change. */
  writeEls(path: string, els: readonly El[]): void;
  /** The last editText on that file, if it is the edit given (its removed characters). */
  lastRemoved(fileId: string, edit: TextEdit): readonly string[] | null;
  read(key: string): ReviewValue | null | undefined;
  keys(): Iterable<string>;
  /** Writes a record (null: removes it) as a local change. */
  put(key: string, value: ReviewValue | null): void;
  newId(prefix: string): string;
  /** The document's onChange, for text this review changed. */
  textChanged(paths: readonly string[]): void;
  /** Ends a local change: one local update. */
  flush(): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const name = (v: string): string => cutText(v, MAX_NAME_LENGTH);

/** A record as stored by another copy: checked field by field, null when it is not one. */
export function parseReviewValue(v: unknown): ReviewValue | null {
  if (!isObject(v)) return null;
  switch (v.t) {
    case 'thread':
      return str(v.file) && str(v.start) && str(v.end) && str(v.quote) && typeof v.resolved === 'boolean'
        ? { t: 'thread', file: v.file, start: v.start, end: v.end, quote: v.quote, resolved: v.resolved }
        : null;
    case 'message':
      return str(v.thread) && str(v.author) && num(v.at) && str(v.text) && typeof v.edited === 'boolean'
        ? { t: 'message', thread: v.thread, author: v.author, at: v.at, text: v.text, edited: v.edited }
        : null;
    case 'insert':
      return str(v.file) && str(v.author) && num(v.at) && str(v.start) && str(v.end)
        ? { t: 'insert', file: v.file, author: v.author, at: v.at, start: v.start, end: v.end }
        : null;
    case 'delete': {
      if (!str(v.file) || !str(v.author) || !num(v.at) || !str(v.text) || !Array.isArray(v.els) || !v.els.every(str)) return null;
      const out: DeleteValue = { t: 'delete', file: v.file, author: v.author, at: v.at, els: [...(v.els as string[])], text: v.text };
      const ins = v.insertion;
      if (isObject(ins) && str(ins.id) && str(ins.author) && num(ins.at)) out.insertion = { id: ins.id, author: ins.author, at: ins.at };
      return out;
    }
    case 'tracking':
      return typeof v.on === 'boolean' ? { t: 'tracking', on: v.on } : null;
    default:
      return null;
  }
}

/** The file a record concerns, for onChange. */
export function fileOfValue(v: ReviewValue, read: (key: string) => ReviewValue | null | undefined): string | null {
  if (v.t === 'thread' || v.t === 'insert' || v.t === 'delete') return v.file;
  if (v.t === 'message') {
    const t = read(`t:${v.thread}`);
    return t?.t === 'thread' ? t.file : null;
  }
  return null;
}

interface Resolved { change: FileTrackedChange; order: number; value: InsertValue | DeleteValue }

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export class MemoryReview implements DocumentReview {
  private readonly listeners = new Set<(e: { paths: ReadonlySet<string> }) => void>();

  constructor(private readonly host: ReviewHost) {}

  // --- reading ---

  threads(path?: string): readonly CommentThread[] {
    const messages = new Map<string, CommentMessage[]>();
    for (const key of this.host.keys()) {
      if (!key.startsWith('m:')) continue;
      const v = this.host.read(key);
      if (v?.t !== 'message') continue;
      const list = messages.get(v.thread) ?? [];
      list.push({ id: key.slice(key.indexOf(':', 2) + 1), author: name(v.author), at: v.at, text: cutText(v.text, MAX_COMMENT_LENGTH), edited: v.edited });
      messages.set(v.thread, list);
    }
    const out: { thread: CommentThread; firstAt: number }[] = [];
    for (const key of this.host.keys()) {
      if (!key.startsWith('t:')) continue;
      const v = this.host.read(key);
      if (v?.t !== 'thread') continue;
      const id = key.slice(2);
      const file = this.host.fileById(v.file);
      const list = messages.get(id);
      if (!file || !list || list.length === 0 || (path !== undefined && file.path !== path)) continue;
      list.sort((a, b) => a.at - b.at || byCodeUnit(a.id, b.id));
      const r = new Anchors(file.els).range(v.start, v.end);
      out.push({
        thread: { id, path: file.path, range: r && r.from < r.to ? r : null, quote: cutText(v.quote, MAX_QUOTE_LENGTH), resolved: v.resolved, messages: list },
        firstAt: list[0]?.at ?? 0,
      });
    }
    return out
      .sort((a, b) => {
        const x = a.thread;
        const y = b.thread;
        return (
          byCodeUnit(x.path, y.path) ||
          (x.range ? 0 : 1) - (y.range ? 0 : 1) ||
          (x.range?.from ?? 0) - (y.range?.from ?? 0) ||
          (x.range?.to ?? 0) - (y.range?.to ?? 0) ||
          a.firstAt - b.firstAt ||
          byCodeUnit(x.id, y.id)
        );
      })
      .map((x) => x.thread);
  }

  changes(path?: string): readonly FileTrackedChange[] {
    return this.resolved(path, false).map((r) => r.change);
  }

  isTracking(): boolean {
    const v = this.host.read('tracking');
    return v?.t === 'tracking' && v.on;
  }

  onChange(listener: (e: { paths: ReadonlySet<string> }) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // --- threads ---

  startThread(path: string, range: TextRange, author: string, at: number, text: string): CommentThread {
    const file = this.host.textFile(path);
    if (!file) throw new Error(`no text file at ${path}`);
    const a = new Anchors(file.els);
    if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to > a.length || range.from >= range.to) {
      throw new Error(`not a stretch of ${path}: ${range.from}..${range.to}`);
    }
    const ids = file.els.filter((e) => e[2] === 0).slice(range.from, range.to);
    const quote = ids.map((e) => e[1]).join('');
    const id = this.host.newId('thread');
    const messageId = this.host.newId('message');
    this.host.put(`t:${id}`, { t: 'thread', file: file.id, start: a.visibleAt(range.from), end: a.visibleAt(range.to - 1), quote: cutText(quote, MAX_QUOTE_LENGTH), resolved: false });
    this.host.put(`m:${id}:${messageId}`, { t: 'message', thread: id, author: name(author), at, text: cutText(text, MAX_COMMENT_LENGTH), edited: false });
    this.done([path]);
    const thread = this.threads(path).find((t) => t.id === id);
    if (!thread) throw new Error('the new thread is not listed');
    return thread;
  }

  reply(threadId: string, author: string, at: number, text: string): CommentMessage {
    const path = this.threadPath(threadId);
    const id = this.host.newId('message');
    const message: CommentMessage = { id, author: name(author), at, text: cutText(text, MAX_COMMENT_LENGTH), edited: false };
    this.host.put(`m:${threadId}:${id}`, { t: 'message', thread: threadId, author: message.author, at, text: message.text, edited: false });
    this.done([path]);
    return message;
  }

  editMessage(threadId: string, messageId: string, text: string): void {
    const path = this.threadPath(threadId);
    const v = this.message(threadId, messageId);
    this.host.put(`m:${threadId}:${messageId}`, { ...v, text: cutText(text, MAX_COMMENT_LENGTH), edited: true });
    this.done([path]);
  }

  deleteMessage(threadId: string, messageId: string): void {
    const path = this.threadPath(threadId);
    this.message(threadId, messageId);
    this.host.put(`m:${threadId}:${messageId}`, null);
    const left = [...this.host.keys()].some((k) => k.startsWith(`m:${threadId}:`) && this.host.read(k)?.t === 'message');
    if (!left) this.host.put(`t:${threadId}`, null);
    this.done([path]);
  }

  setResolved(threadId: string, resolved: boolean): void {
    const path = this.threadPath(threadId);
    const v = this.host.read(`t:${threadId}`);
    if (v?.t === 'thread') this.host.put(`t:${threadId}`, { ...v, resolved });
    this.done([path]);
  }

  deleteThread(threadId: string): void {
    const path = this.threadPath(threadId);
    this.host.put(`t:${threadId}`, null);
    this.done([path]);
  }

  setTracking(on: boolean): void {
    this.host.put('tracking', { t: 'tracking', on });
    this.done([]);
  }

  // --- suggestions ---

  record(path: string, edit: TextEdit, author: string, at: number): void {
    const file = this.host.textFile(path);
    if (!file) throw new Error(`no text file at ${path}`);
    const who = name(author);
    const after = this.resolved(path, true);
    const ops = trackEdit(
      after.map((r) => r.change),
      edit,
      who,
    );
    if (ops.length === 0) return;
    let els = file.els;
    // The removed characters this edit left as tombstones, in order; this copy makes them when it lacks them.
    let removed = edit.removed.length > 0 ? this.host.lastRemoved(file.id, edit) : [];
    if (removed === null) {
      const made = insertTombstones(els, edit.from, edit.removed, () => this.host.newId('char'));
      els = made.els;
      removed = made.ids;
      this.host.writeEls(path, els);
    }
    const authorOf = new Map(after.map((r) => [r.change.id, r.change.author]));
    const own = new Set<number>();
    for (const cut of edit.before?.cuts ?? []) if (authorOf.get(cut.id) === who) for (let i = cut.from; i < cut.to; i++) own.add(i);
    const stream = removed.filter((_, i) => !own.has(i));
    this.apply(path, file.id, ops, who, at, stream);
    this.done([path]);
  }

  accept(changeId: string | readonly string[]): void {
    const ids = typeof changeId === 'string' ? [changeId] : [...changeId];
    const found = ids.map((id) => this.change(id));
    const paths = new Set<string>();
    for (const [i, id] of ids.entries()) {
      const v = this.host.read(`c:${id}`);
      if (!v || (v.t !== 'insert' && v.t !== 'delete')) continue;
      this.host.put(`c:${id}`, null);
      paths.add(found[i]?.path ?? '');
      if (v.t === 'insert') this.unlink(id);
    }
    this.done([...paths]);
  }

  reject(changeId: string | readonly string[]): void {
    const ids = typeof changeId === 'string' ? [changeId] : [...changeId];
    for (const id of ids) this.change(id);
    const paths = new Set<string>();
    for (const id of ids) {
      const v = this.host.read(`c:${id}`);
      if (!v || (v.t !== 'insert' && v.t !== 'delete')) continue;
      const file = this.host.fileById(v.file);
      this.host.put(`c:${id}`, null);
      if (!file) continue;
      paths.add(file.path);
      const a = new Anchors(file.els);
      if (v.t === 'insert') {
        const [s, e] = [a.indexOf(v.start), a.indexOf(v.end)];
        if (s >= 0 && e >= s) this.host.writeEls(file.path, bury(file.els, new Set(a.visibleBetween(s, e))));
        for (const key of [...this.host.keys()]) {
          const d = this.host.read(key);
          if (key.startsWith('c:') && d?.t === 'delete' && d.insertion?.id === id) this.host.put(key, null);
        }
      } else {
        this.host.writeEls(file.path, revive(file.els, new Set(v.els)));
        if (v.insertion) this.pendingAgain(file.path, v.file, v.els, v.insertion);
      }
    }
    this.host.textChanged([...paths]);
    this.done([...paths]);
  }

  // --- for the document ---

  /** Records changed through applyUpdate or merge: tells the listeners. */
  absorbed(paths: ReadonlySet<string>): void {
    this.emit(paths);
  }

  destroy(): void {
    this.listeners.clear();
  }

  // --- internals ---

  private done(paths: readonly string[]): void {
    this.host.flush();
    this.emit(new Set(paths));
  }

  private emit(paths: ReadonlySet<string>): void {
    const e = { paths };
    for (const l of [...this.listeners]) l(e);
  }

  /** The path of a listed thread; throws for an unknown one. */
  private threadPath(threadId: string): string {
    const t = this.threads().find((x) => x.id === threadId);
    if (!t) throw new Error(`no thread ${threadId}`);
    return t.path;
  }

  private message(threadId: string, messageId: string): MessageValue {
    const v = this.host.read(`m:${threadId}:${messageId}`);
    if (v?.t !== 'message' || v.thread !== threadId) throw new Error(`no message ${messageId} in thread ${threadId}`);
    return v;
  }

  /** A listed suggestion; throws for an unknown one. */
  private change(id: string): FileTrackedChange {
    const c = this.changes().find((x) => x.id === id);
    if (!c) throw new Error(`no suggestion ${id}`);
    return c;
  }

  /** Deletions cut from insertion `id` no longer name it. */
  private unlink(id: string): void {
    for (const key of [...this.host.keys()]) {
      const d = this.host.read(key);
      if (!key.startsWith('c:') || d?.t !== 'delete' || d.insertion?.id !== id) continue;
      const { insertion: _gone, ...rest } = d;
      this.host.put(key, rest);
    }
  }

  /**
   * A rejected deletion cut from a pending insertion came back: each run of it
   * that no pending insertion covers is recorded as text typed by that
   * insertion's author at its time, so it is pending again.
   */
  private pendingAgain(path: string, fileId: string, elIds: readonly string[], from: CutFrom): void {
    const file = this.host.fileById(fileId);
    if (!file) return;
    const ids = new Set(elIds);
    const covered = this.resolved(path, false).filter((r) => r.change.kind === 'insert');
    const offsets: number[] = [];
    let offset = 0;
    for (const e of file.els) {
      if (e[2] === 1) continue;
      const o = offset++;
      if (ids.has(e[0]) && !covered.some((r) => r.change.kind === 'insert' && r.change.range.from <= o && o < r.change.range.to)) offsets.push(o);
    }
    const runs: { from: number; to: number }[] = [];
    for (const o of offsets) {
      const last = runs.at(-1);
      if (last && last.to === o) last.to = o + 1;
      else runs.push({ from: o, to: o + 1 });
    }
    const text = file.els.filter((e) => e[2] === 0).map((e) => e[1]).join('');
    for (const run of runs) {
      const ops = trackEdit(
        this.resolved(path, true).map((r) => r.change),
        { from: run.from, removed: '', inserted: text.slice(run.from, run.to) },
        from.author,
      );
      this.apply(path, fileId, ops, from.author, from.at, []);
    }
  }

  /** Applies trackEdit's ops to the records of one file. `stream`: the removed characters the deletion ops take, in order. */
  private apply(path: string, fileId: string, ops: readonly TrackOp[], author: string, at: number, stream: string[]): void {
    for (const op of ops) {
      const file = this.host.fileById(fileId);
      if (!file) return;
      const a = new Anchors(file.els);
      switch (op.op) {
        case 'add-insert':
          this.host.put(`c:${this.host.newId('change')}`, { t: 'insert', file: fileId, author, at, start: a.visibleAt(op.range.from), end: a.visibleAt(op.range.to - 1) });
          break;
        case 'extend-insert': {
          const v = this.host.read(`c:${op.id}`);
          if (v?.t !== 'insert') break;
          const now = a.range(v.start, v.end);
          if (!now) break;
          // Only the anchor on the side that grew moves.
          this.host.put(`c:${op.id}`, {
            ...v,
            start: op.range.from < now.from ? a.visibleAt(op.range.from) : v.start,
            end: op.range.to > now.to ? a.visibleAt(op.range.to - 1) : v.end,
          });
          break;
        }
        case 'split-insert': {
          const v = this.host.read(`c:${op.id}`);
          if (v?.t !== 'insert') break;
          const now = a.range(v.start, v.end);
          if (!now) break;
          const head = op.range.from > now.from;
          const tail = now.to > op.range.to;
          if (!head && !tail) this.host.put(`c:${op.id}`, null);
          else if (!head) this.host.put(`c:${op.id}`, { ...v, start: a.visibleAt(op.range.to) });
          else if (!tail) this.host.put(`c:${op.id}`, { ...v, end: a.visibleAt(op.range.from - 1) });
          else {
            const tailId = this.host.newId('change');
            this.host.put(`c:${tailId}`, { ...v, start: a.visibleAt(op.range.to) });
            this.host.put(`c:${op.id}`, { ...v, end: a.visibleAt(op.range.from - 1) });
            for (const r of this.resolved(path, true)) {
              if (r.value.t === 'delete' && r.value.insertion?.id === op.id && r.change.kind === 'delete' && r.change.position >= op.range.to) {
                this.host.put(`c:${r.change.id}`, { ...r.value, insertion: { ...r.value.insertion, id: tailId } });
              }
            }
          }
          break;
        }
        case 'add-delete': {
          const text = cutText(op.text, MAX_DELETED_TEXT_LENGTH);
          const els = stream.splice(0, op.text.length).slice(0, text.length);
          const value: DeleteValue = { t: 'delete', file: fileId, author, at, els, text };
          if (op.insertion) value.insertion = { id: op.insertion.id, author: name(op.insertion.author), at: op.insertion.at };
          this.host.put(`c:${this.host.newId('change')}`, value);
          break;
        }
        case 'extend-delete': {
          const v = this.host.read(`c:${op.id}`);
          const taken = stream.splice(0, op.text.length);
          if (v?.t !== 'delete') break;
          const whole = op.side === 'before' ? op.text + v.text : v.text + op.text;
          const els = op.side === 'before' ? [...taken, ...v.els] : [...v.els, ...taken];
          const text = cutText(whole, MAX_DELETED_TEXT_LENGTH);
          this.host.put(`c:${op.id}`, { ...v, text, els: els.slice(0, text.length) });
          break;
        }
        case 'remove':
          this.host.put(`c:${op.id}`, null);
          break;
      }
    }
  }

  /** The suggestions of one file or all, resolved and in text order; with `empty`, insertions left empty too (what trackEdit wants). */
  private resolved(path: string | undefined, empty: boolean): Resolved[] {
    const views = new Map<string, { path: string; anchors: Anchors } | null>();
    const view = (fileId: string) => {
      if (!views.has(fileId)) {
        const f = this.host.fileById(fileId);
        views.set(fileId, f ? { path: f.path, anchors: new Anchors(f.els) } : null);
      }
      return views.get(fileId) ?? null;
    };
    const out: Resolved[] = [];
    for (const key of this.host.keys()) {
      if (!key.startsWith('c:')) continue;
      const v = this.host.read(key);
      if (v?.t !== 'insert' && v?.t !== 'delete') continue;
      const f = view(v.file);
      if (!f || (path !== undefined && f.path !== path)) continue;
      const id = key.slice(2);
      if (v.t === 'insert') {
        const range = f.anchors.range(v.start, v.end);
        if (!range || (!empty && range.from >= range.to)) continue;
        out.push({ change: { id, kind: 'insert', path: f.path, range, author: name(v.author), at: v.at }, order: f.anchors.indexOf(v.start), value: v });
      } else {
        const first = v.els.find((e) => f.anchors.has(e));
        const position = first === undefined ? null : f.anchors.point(first);
        if (first === undefined || position === null) continue;
        const change: TrackedChange & { path: string } = { id, kind: 'delete', path: f.path, position, text: cutText(v.text, MAX_DELETED_TEXT_LENGTH), author: name(v.author), at: v.at };
        if (v.insertion) change.insertion = { id: v.insertion.id, author: name(v.insertion.author), at: v.insertion.at };
        out.push({ change, order: f.anchors.indexOf(first), value: v });
      }
    }
    const pos = (c: FileTrackedChange): number => (c.kind === 'insert' ? c.range.from : c.position);
    return out.sort((a, b) => byCodeUnit(a.change.path, b.change.path) || pos(a.change) - pos(b.change) || a.order - b.order || byCodeUnit(a.change.id, b.change.id));
  }
}
