import * as Y from 'yjs';
import {
  MAX_COMMENT_LENGTH,
  MAX_DELETED_TEXT_LENGTH,
  MAX_NAME_LENGTH,
  MAX_QUOTE_LENGTH,
  beforeEdit,
  cutText,
  presenceColor,
  trackEdit,
  type CutFrom,
  type TextEdit,
  type TextRange,
  type TrackOp,
  type TrackedChange,
} from '@core/domain';
import type { CommentMessage, CommentThread, DocumentReview, FileTrackedChange } from '@core/application';
import { TextIndex, joinRuns, listToRuns, runsLength, runsToList, takeRuns, type Point, type Run } from './anchors';

/*
 * The review section of a Yjs project document (M4b): comments and track changes.
 *
 * Layout. Four root types, so that no copy ever creates a container another copy
 * creates too (two copies creating one nested map at once would lose one of them):
 *
 *   getMap('review')          tracking: boolean, the switch (last write wins)
 *   getMap('reviewThreads')   thread id -> Y.Map
 *       file      the file's record id (so a thread follows renames)
 *       start     [client, clock] of its first character
 *       end       [client, clock] of its last character
 *       quote     string, cut to MAX_QUOTE_LENGTH
 *       resolved  boolean
 *       messages  Y.Map: message id -> Y.Map { author, at, text, edited }
 *   getMap('reviewChanges')   suggestion id -> Y.Map
 *       kind 'insert'  file, author, at, start, end (as a thread's)
 *       kind 'delete'  file, author, at, text (the kept text, cut to
 *                      MAX_DELETED_TEXT_LENGTH), runs: [client, clock, length, ...]
 *                      the ids of its removed characters in text order (as many as
 *                      `text` has), insertion?: { id, author, at }
 *   getMap('reviewRevived')   "client:clock" -> [length, client, clock]: the
 *                      characters from that id on were brought back as the
 *                      characters from the second id on (a rejected deletion, or an
 *                      undo or redo in a bound editor). Each copy sets Item.redone
 *                      from it (see anchors.ts).
 *
 * A thread's messages live inside its own map, and a suggestion's fields inside
 * its own: deleting the thread, a message or a suggestion deletes the map, and a
 * concurrent write into a deleted map is lost, so a deletion beats any
 * concurrent write to the same record (the port's merge rules). Two replies are
 * two keys, both kept. Accept and reject both delete the suggestion's key, so
 * accepting on one copy and rejecting on another ends with no suggestion and the
 * text as rejected.
 *
 * Old documents have none of these maps: no threads, no suggestions, tracking
 * off. Every record is read field by field, with the limits applied again, and
 * a record that cannot be read or whose anchor cannot be resolved is skipped.
 *
 * A rejected deletion brings back its very characters: for each stretch of its
 * removed items, a new item with the same content is put right before the
 * deleted one (as Y.UndoManager's redoItem does), and the old item's `redone`
 * names it, so anchors on those characters (a comment, the insertion it was cut
 * from) cover them again. `redone` is local to a Yjs copy; the stretch is
 * written to reviewRevived, which every copy reads back into `redone`.
 */

type DeleteSet = Y.Transaction['deleteSet'];
type Id = [number, number];

interface ThreadRecord { id: string; map: Y.Map<unknown>; file: string; start: Id; end: Id; quote: string; resolved: boolean; messages: Y.Map<unknown> }
interface InsertRecord { kind: 'insert'; id: string; map: Y.Map<unknown>; file: string; author: string; at: number; start: Id; end: Id }
interface DeleteRecord { kind: 'delete'; id: string; map: Y.Map<unknown>; file: string; author: string; at: number; text: string; runs: Run[]; insertion?: CutFrom }
type ChangeRecord = InsertRecord | DeleteRecord;

interface Resolved { change: FileTrackedChange; order: number; record: ChangeRecord }

/** What the review needs from its document. */
export interface ReviewHost {
  readonly ydoc: Y.Doc;
  /** The record id and Y.Text of the text file at `path`; throws when there is none. */
  textAt(path: string): { id: string; text: Y.Text };
  /** The path and Y.Text of the live text file with that record id, or null. */
  liveText(id: string): { path: string; text: Y.Text } | null;
  /** The path a record id had or has, for change events; null when unknown. */
  pathOf(id: string): string | null;
  newId(): string;
  /** The transaction origin of API writes. */
  readonly origin: symbol;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clock = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const name = (v: string): string => cutText(v, MAX_NAME_LENGTH);
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function readId(v: unknown): Id | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [c, k] = v as unknown[];
  return clock(c) && clock(k) ? [c, k] : null;
}

function readThread(id: string, value: unknown): ThreadRecord | null {
  if (!(value instanceof Y.Map)) return null;
  const map = value as Y.Map<unknown>;
  const file = map.get('file');
  const start = readId(map.get('start'));
  const end = readId(map.get('end'));
  const quote = map.get('quote');
  const resolved = map.get('resolved');
  const messages = map.get('messages');
  if (!str(file) || !start || !end || !str(quote) || typeof resolved !== 'boolean' || !(messages instanceof Y.Map)) return null;
  return { id, map, file, start, end, quote: cutText(quote, MAX_QUOTE_LENGTH), resolved, messages: messages as Y.Map<unknown> };
}

function readMessage(id: string, value: unknown): CommentMessage | null {
  if (!(value instanceof Y.Map)) return null;
  const map = value as Y.Map<unknown>;
  const author = map.get('author');
  const at = map.get('at');
  const text = map.get('text');
  const edited = map.get('edited');
  if (!str(author) || !num(at) || !str(text) || typeof edited !== 'boolean') return null;
  return { id, author: name(author), at, text: cutText(text, MAX_COMMENT_LENGTH), edited };
}

function readChange(id: string, value: unknown): ChangeRecord | null {
  if (!(value instanceof Y.Map)) return null;
  const map = value as Y.Map<unknown>;
  const kind = map.get('kind');
  const file = map.get('file');
  const author = map.get('author');
  const at = map.get('at');
  if (!str(file) || !str(author) || !num(at)) return null;
  if (kind === 'insert') {
    const start = readId(map.get('start'));
    const end = readId(map.get('end'));
    return start && end ? { kind, id, map, file, author: name(author), at, start, end } : null;
  }
  if (kind === 'delete') {
    const text = map.get('text');
    const runs = listToRuns(map.get('runs'));
    if (!str(text) || text.length === 0 || !runs) return null;
    const kept = cutText(text, MAX_DELETED_TEXT_LENGTH);
    const out: DeleteRecord = { kind, id, map, file, author: name(author), at, text: kept, runs: takeRuns(runs, kept.length).taken };
    const ins = map.get('insertion');
    if (isObject(ins) && str(ins.id) && str(ins.author) && num(ins.at)) out.insertion = { id: ins.id, author: name(ins.author), at: ins.at };
    return out;
  }
  return null;
}

/** "client:clock" -> [client, clock], or null. */
function readKey(key: string): Id | null {
  const m = /^(\d+):(\d+)$/.exec(key);
  if (!m) return null;
  const c = Number(m[1]);
  const k = Number(m[2]);
  return clock(c) && clock(k) ? [c, k] : null;
}

function readRevived(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [l, c, k] = value as unknown[];
  return clock(l) && l > 0 && clock(c) && clock(k) ? [l, c, k] : null;
}

const newMap = (entries: Record<string, unknown>): Y.Map<unknown> => {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(entries)) if (v !== undefined) m.set(k, v);
  return m;
};

interface FileCache {
  stamp: string;
  changes: Resolved[];
  threads: CommentThread[] | null;
  marks: ReviewMark[] | null;
}

/** What the editor draws (LatexEditor declares the same shape; the two packages cannot import each other). */
export interface ReviewMark {
  kind: 'comment' | 'insert' | 'delete';
  id: string;
  from: number; to: number;          // equal for a deletion
  text?: string;                     // a deletion's kept text
  author: string; color: string;     // color: presenceColor(author)
  active?: boolean;                  // the one selected in the panel
}

export class YjsReview implements DocumentReview {
  private readonly root: Y.Map<unknown>;
  private readonly threadMap: Y.Map<unknown>;
  private readonly changeMap: Y.Map<unknown>;
  private readonly revivedMap: Y.Map<unknown>;
  private readonly listeners = new Set<(e: { paths: ReadonlySet<string> }) => void>();
  private readonly indexes = new WeakMap<Y.Text, TextIndex>();
  private readonly cache = new Map<string, FileCache>();
  /** Bumped by every change to review data (here, at once; from elsewhere, before observers run). */
  private gen = 0;
  /** Files of records, so a deleted record's file is still known. */
  private readonly fileOf = new Map<string, string>();
  private pendingPaths = new Set<string>();
  private pendingFire = false;
  /** Per text, the delete set of the last transaction that changed it (record() reads the removed characters from it). */
  private readonly lastDeletes = new WeakMap<Y.Text, DeleteSet>();
  /** reviewRevived entries already read into Item.redone, as "key=value". */
  private readonly applied = new Set<string>();
  private groups: { gen: number; threads: Map<string, ThreadRecord[]>; changes: Map<string, ChangeRecord[]> } | null = null;
  private destroyed = false;

  constructor(private readonly host: ReviewHost) {
    const doc = host.ydoc;
    this.root = doc.getMap('review');
    this.threadMap = doc.getMap('reviewThreads');
    this.changeMap = doc.getMap('reviewChanges');
    this.revivedMap = doc.getMap('reviewRevived');
    for (const [id, v] of this.threadMap) {
      const t = readThread(id, v);
      if (t) this.fileOf.set(`t:${id}`, t.file);
    }
    for (const [id, v] of this.changeMap) {
      const c = readChange(id, v);
      if (c) this.fileOf.set(`c:${id}`, c.file);
    }
    doc.on('beforeObserverCalls', this.beforeObservers);
    doc.on('afterTransaction', this.afterTransaction);
    this.root.observe(this.onRoot);
    this.threadMap.observeDeep(this.onThreads);
    this.changeMap.observeDeep(this.onChanges);
    this.revivedMap.observe(this.onRevived);
    this.readRevived();
  }

  /** The root types that hold suggestions, for an editor's undo manager. */
  get changesType(): Y.Map<unknown> {
    return this.changeMap;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.listeners.clear();
    const doc = this.host.ydoc;
    doc.off('beforeObserverCalls', this.beforeObservers);
    doc.off('afterTransaction', this.afterTransaction);
    this.root.unobserve(this.onRoot);
    this.threadMap.unobserveDeep(this.onThreads);
    this.changeMap.unobserveDeep(this.onChanges);
    this.revivedMap.unobserve(this.onRevived);
  }

  // --- reading ---

  threads(path?: string): readonly CommentThread[] {
    const out: CommentThread[] = [];
    for (const fileId of this.grouped().threads.keys()) {
      const live = this.host.liveText(fileId);
      if (!live || (path !== undefined && live.path !== path)) continue;
      const c = this.cacheFor(fileId, live.path, live.text);
      c.threads ??= this.computeThreads(fileId, live.path, live.text);
      out.push(...c.threads);
    }
    // Stable: each file's threads stay in their order.
    return out.sort((x, y) => byCodeUnit(x.path, y.path));
  }

  changes(path?: string): readonly FileTrackedChange[] {
    const out: FileTrackedChange[] = [];
    for (const fileId of this.grouped().changes.keys()) {
      const live = this.host.liveText(fileId);
      if (!live || (path !== undefined && live.path !== path)) continue;
      for (const r of this.resolvedOf(fileId, live.path, live.text)) if (r.change.kind === 'delete' || r.change.range.from < r.change.range.to) out.push(r.change);
    }
    return out.sort((a, b) => byCodeUnit(a.path, b.path));
  }

  isTracking(): boolean {
    return this.root.get('tracking') === true;
  }

  onChange(listener: (e: { paths: ReadonlySet<string> }) => void): () => void {
    if (!this.destroyed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // --- threads ---

  startThread(path: string, range: TextRange, author: string, at: number, text: string): CommentThread {
    const { id: fileId, text: ytext } = this.host.textAt(path);
    const index = this.index(ytext);
    if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to > index.length || range.from >= range.to) {
      throw new Error(`not a stretch of ${path}: ${range.from}..${range.to}`);
    }
    const id = this.host.newId();
    const messageId = this.host.newId();
    const quote = cutText(ytext.toString().slice(range.from, range.to), MAX_QUOTE_LENGTH);
    this.write(() => {
      const messages = new Y.Map<unknown>();
      const thread = newMap({ file: fileId, start: index.idAt(range.from), end: index.idAt(range.to - 1), quote, resolved: false });
      thread.set('messages', messages);
      this.threadMap.set(id, thread);
      messages.set(messageId, newMap({ author: name(author), at, text: cutText(text, MAX_COMMENT_LENGTH), edited: false }));
    });
    const thread = this.threads(path).find((t) => t.id === id);
    if (!thread) throw new Error('the new thread is not listed');
    return thread;
  }

  reply(threadId: string, author: string, at: number, text: string): CommentMessage {
    const t = this.thread(threadId);
    const id = this.host.newId();
    const message: CommentMessage = { id, author: name(author), at, text: cutText(text, MAX_COMMENT_LENGTH), edited: false };
    this.write(() => {
      t.messages.set(id, newMap({ author: message.author, at, text: message.text, edited: false }));
    });
    return message;
  }

  editMessage(threadId: string, messageId: string, text: string): void {
    const m = this.message(this.thread(threadId), messageId);
    this.write(() => {
      m.set('text', cutText(text, MAX_COMMENT_LENGTH));
      m.set('edited', true);
    });
  }

  deleteMessage(threadId: string, messageId: string): void {
    const t = this.thread(threadId);
    this.message(t, messageId);
    this.write(() => {
      t.messages.delete(messageId);
      const left = [...t.messages].some(([id, v]) => readMessage(id, v) !== null);
      if (!left) this.threadMap.delete(threadId);
    });
  }

  setResolved(threadId: string, resolved: boolean): void {
    const t = this.thread(threadId);
    this.write(() => {
      t.map.set('resolved', resolved);
    });
  }

  deleteThread(threadId: string): void {
    this.thread(threadId);
    this.write(() => {
      this.threadMap.delete(threadId);
    });
  }

  setTracking(on: boolean): void {
    this.write(() => {
      this.root.set('tracking', on);
    });
  }

  // --- suggestions ---

  record(path: string, edit: TextEdit, author: string, at: number): void {
    const { id: fileId, text } = this.host.textAt(path);
    this.write(() => {
      this.recordIn(fileId, text, edit, author, at, null);
    });
  }

  /**
   * Records a local edit inside the caller's transaction (an editor binding,
   * which applies the edit and records it in one transaction). `removed`: the
   * ids of the removed characters, in order, read before the edit was applied.
   */
  recordIn(fileId: string, text: Y.Text, edit: TextEdit, author: string, at: number, removed: readonly Run[] | null): void {
    const who = name(author);
    const after = this.resolvedOf(fileId, '', text);
    const ops = trackEdit(
      after.map((r) => r.change),
      edit,
      who,
    );
    if (ops.length === 0) return;
    let runs: readonly Run[] = [];
    if (edit.removed.length > 0) runs = removed ?? this.removedRuns(text, edit) ?? this.makeTombstones(text, edit);
    // The removed characters that were the author's own pending text need no record.
    const own = new Array<boolean>(edit.removed.length).fill(false);
    const authorOf = new Map(after.map((r) => [r.change.id, r.change.author]));
    for (const cut of edit.before?.cuts ?? []) if (authorOf.get(cut.id) === who) for (let i = Math.max(0, cut.from); i < Math.min(own.length, cut.to); i++) own[i] = true;
    let stream: Run[] = [];
    let rest: Run[] = [...runs];
    for (let i = 0; i < own.length; ) {
      let j = i;
      while (j < own.length && own[j] === own[i]) j++;
      const { taken, rest: r } = takeRuns(rest, j - i);
      if (!own[i]) stream = joinRuns(stream, taken);
      rest = r;
      i = j;
    }
    this.apply(fileId, text, ops, who, at, stream);
  }

  accept(changeId: string | readonly string[]): void {
    const ids = typeof changeId === 'string' ? [changeId] : [...changeId];
    for (const id of ids) this.change(id);
    this.write(() => {
      for (const id of ids) {
        const c = readChange(id, this.changeMap.get(id));
        if (!c) continue;
        this.changeMap.delete(id);
        if (c.kind === 'insert') this.unlink(id);
      }
    });
  }

  reject(changeId: string | readonly string[]): void {
    const ids = typeof changeId === 'string' ? [changeId] : [...changeId];
    for (const id of ids) this.change(id);
    this.write((tr) => {
      for (const id of ids) {
        const c = readChange(id, this.changeMap.get(id));
        if (!c) continue;
        const live = this.host.liveText(c.file);
        this.changeMap.delete(id);
        this.gen++;
        if (!live) continue;
        if (c.kind === 'insert') {
          const range = this.index(live.text).range(c.start, c.end);
          if (range && range.to > range.from) live.text.delete(range.from, range.to - range.from);
          for (const [key, v] of [...this.changeMap]) {
            const d = readChange(key, v);
            if (d?.kind === 'delete' && d.insertion?.id === id) this.changeMap.delete(key);
          }
          this.gen++;
        } else {
          const back = this.revive(tr, live.text, c.runs);
          this.gen++;
          if (c.insertion && back.length > 0) this.pendingAgain(c.file, live.text, back, c.insertion);
        }
      }
    });
  }

  // --- for the binding ---

  /**
   * Inside the caller's transaction: applies one local edit to `text` and
   * records it, as record() does, reading what it needs just before.
   * `removed` is the text at [from, from + removedLength).
   */
  trackedEdit(fileId: string, text: Y.Text, from: number, removed: string, inserted: string, author: string, at: number): void {
    const listed = this.resolvedOf(fileId, '', text)
      .map((r) => r.change)
      .filter((c) => c.kind === 'delete' || c.range.from < c.range.to);
    const before = beforeEdit(listed, from, removed.length);
    const runs = this.index(text).runsAt(from, removed.length);
    if (removed.length > 0) text.delete(from, removed.length);
    if (inserted.length > 0) text.insert(from, inserted);
    this.recordIn(fileId, text, { from, removed, inserted, before }, author, at, runs);
  }

  /** The marks of the live text file with record id `fileId`, in text order; the same array while nothing changed. */
  marksOf(fileId: string): readonly ReviewMark[] {
    const live = this.host.liveText(fileId);
    if (!live) return [];
    const c = this.cacheFor(fileId, live.path, live.text);
    if (c.marks) return c.marks;
    c.threads ??= this.computeThreads(fileId, live.path, live.text);
    const marks: ReviewMark[] = [];
    for (const t of c.threads) {
      const author = t.messages[0]?.author ?? '';
      if (t.range) marks.push({ kind: 'comment', id: t.id, from: t.range.from, to: t.range.to, author, color: presenceColor(author) });
    }
    for (const { change: ch } of c.changes) {
      if (ch.kind === 'insert') {
        if (ch.range.from < ch.range.to) marks.push({ kind: 'insert', id: ch.id, from: ch.range.from, to: ch.range.to, author: ch.author, color: presenceColor(ch.author) });
      } else {
        marks.push({ kind: 'delete', id: ch.id, from: ch.position, to: ch.position, text: ch.text, author: ch.author, color: presenceColor(ch.author) });
      }
    }
    // Stable: a deletion before a comment or insertion starting at its position, deletions in the order of their characters.
    marks.sort((a, b) => a.from - b.from || (a.kind === 'delete' ? 0 : 1) - (b.kind === 'delete' ? 0 : 1) || a.to - b.to);
    c.marks = marks;
    return marks;
  }

  /** The current index of a text, rebuilt when it changed. */
  index(text: Y.Text): TextIndex {
    let index = this.indexes.get(text);
    if (!index) {
      index = new TextIndex(this.host.ydoc, text);
      this.indexes.set(text, index);
    }
    index.refresh();
    return index;
  }

  /**
   * After an undo or redo in a bound editor: characters of `text` it brought
   * back (deleted items in `deletions` that now have `redone`) are written to
   * reviewRevived, so anchors on them follow on every copy.
   */
  noteRedone(text: Y.Text, deletions: DeleteSet): void {
    if (this.destroyed) return;
    const entries: [string, [number, number, number]][] = [];
    this.host.ydoc.transact((tr) => {
      Y.iterateDeletedStructs(tr, deletions, (s) => {
        if (!(s instanceof Y.Item) || s.parent !== text || s.redone === null) return;
        const key = `${s.id.client}:${s.id.clock}`;
        const value: [number, number, number] = [s.length, s.redone.client, s.redone.clock];
        const had = readRevived(this.revivedMap.get(key));
        if (!had || had.join() !== value.join()) entries.push([key, value]);
      });
      for (const [key, value] of entries) {
        this.revivedMap.set(key, value);
        this.applied.add(`${key}=${value.join()}`);
      }
    }, this.host.origin);
  }

  // --- internals ---

  private write(fn: (tr: Y.Transaction) => void): void {
    if (this.destroyed) throw new Error('document was destroyed');
    this.host.ydoc.transact((tr) => {
      fn(tr);
      this.gen++;
    }, this.host.origin);
  }

  private emit(paths: ReadonlySet<string>): void {
    const e = { paths };
    for (const l of [...this.listeners]) l(e);
  }

  private readonly beforeObservers = (tr: Y.Transaction): void => {
    for (const type of tr.changed.keys()) {
      if (type instanceof Y.Text) this.lastDeletes.set(type, tr.deleteSet);
      let t: object = type;
      for (let item = type._item; item !== null && item.parent instanceof Y.AbstractType; item = (item.parent as Y.AbstractType<Y.YEvent<never>>)._item) t = item.parent;
      if (t === this.root || t === this.threadMap || t === this.changeMap || t === this.revivedMap) this.gen++;
    }
  };

  private readonly afterTransaction = (): void => {
    const paths = this.pendingPaths;
    const fire = this.pendingFire;
    this.pendingPaths = new Set();
    this.pendingFire = false;
    if (fire && !this.destroyed) this.emit(paths);
  };

  private readonly onRoot = (e: Y.YMapEvent<unknown>): void => {
    if (e.keysChanged.has('tracking')) this.pendingFire = true;
  };

  private touched(key: string, file: string | null): void {
    const before = this.fileOf.get(key);
    for (const f of [before, file]) {
      const p = f === undefined || f === null ? null : this.host.pathOf(f);
      if (p !== null) this.pendingPaths.add(p);
    }
    if (file === null) this.fileOf.delete(key);
    else this.fileOf.set(key, file);
    this.pendingFire = true;
  }

  private readonly onThreads = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    const ids = new Set<string>();
    for (const e of events) {
      if (e.target === this.threadMap) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) ids.add(k);
      else if (typeof e.path[0] === 'string') ids.add(e.path[0]);
    }
    for (const id of ids) this.touched(`t:${id}`, readThread(id, this.threadMap.get(id))?.file ?? null);
  };

  private readonly onChanges = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    const ids = new Set<string>();
    for (const e of events) {
      if (e.target === this.changeMap) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) ids.add(k);
      else if (typeof e.path[0] === 'string') ids.add(e.path[0]);
    }
    for (const id of ids) this.touched(`c:${id}`, readChange(id, this.changeMap.get(id))?.file ?? null);
  };

  private readonly onRevived = (): void => {
    this.readRevived();
  };

  /** Every readable record, by file record id; read again only after review data changed. */
  private grouped(): { threads: Map<string, ThreadRecord[]>; changes: Map<string, ChangeRecord[]> } {
    if (this.groups && this.groups.gen === this.gen) return this.groups;
    const threads = new Map<string, ThreadRecord[]>();
    const changes = new Map<string, ChangeRecord[]>();
    for (const [id, v] of this.threadMap) {
      const t = readThread(id, v);
      if (!t) continue;
      const list = threads.get(t.file) ?? [];
      list.push(t);
      threads.set(t.file, list);
    }
    for (const [id, v] of this.changeMap) {
      const c = readChange(id, v);
      if (!c) continue;
      const list = changes.get(c.file) ?? [];
      list.push(c);
      changes.set(c.file, list);
    }
    this.groups = { gen: this.gen, threads, changes };
    return this.groups;
  }

  private cacheFor(fileId: string, path: string, text: Y.Text): FileCache {
    const index = this.index(text);
    const stamp = `${index.version}|${this.gen}|${path}`;
    let c = this.cache.get(fileId);
    if (!c || c.stamp !== stamp) {
      c = { stamp, changes: this.computeChanges(fileId, path, index), threads: null, marks: null };
      this.cache.set(fileId, c);
    }
    return c;
  }

  /** The suggestions of one file, resolved, in text order, insertions left empty included (what trackEdit wants). */
  private resolvedOf(fileId: string, path: string, text: Y.Text): Resolved[] {
    const p = path === '' ? (this.host.liveText(fileId)?.path ?? '') : path;
    return this.cacheFor(fileId, p, text).changes;
  }

  private computeChanges(fileId: string, path: string, index: TextIndex): Resolved[] {
    const out: Resolved[] = [];
    for (const r of this.grouped().changes.get(fileId) ?? []) {
      const id = r.id;
      if (r.kind === 'insert') {
        const a = index.point(r.start[0], r.start[1]);
        const range = index.range(r.start, r.end);
        if (!a || !range) continue;
        out.push({ change: { id, kind: 'insert', path, range, author: r.author, at: r.at }, order: a.order, record: r });
      } else {
        const first = r.runs[0];
        const p: Point | null = first ? index.point(first[0], first[1]) : null;
        if (!p) continue;
        const change: FileTrackedChange = { id, kind: 'delete', path, position: p.offset, text: r.text, author: r.author, at: r.at };
        if (r.insertion) change.insertion = { ...r.insertion };
        out.push({ change, order: p.order, record: r });
      }
    }
    const pos = (c: TrackedChange): number => (c.kind === 'insert' ? c.range.from : c.position);
    return out.sort((a, b) => pos(a.change) - pos(b.change) || a.order - b.order || byCodeUnit(a.change.id, b.change.id));
  }

  private computeThreads(fileId: string, path: string, text: Y.Text): CommentThread[] {
    const index = this.index(text);
    const out: { thread: CommentThread; firstAt: number }[] = [];
    for (const t of this.grouped().threads.get(fileId) ?? []) {
      const id = t.id;
      const messages: CommentMessage[] = [];
      for (const [mid, mv] of t.messages) {
        const m = readMessage(mid, mv);
        if (m) messages.push(m);
      }
      if (messages.length === 0) continue;
      messages.sort((a, b) => a.at - b.at || byCodeUnit(a.id, b.id));
      if (!index.point(t.start[0], t.start[1]) || !index.point(t.end[0], t.end[1])) continue;
      const r = index.range(t.start, t.end);
      out.push({ thread: { id, path, range: r && r.from < r.to ? r : null, quote: t.quote, resolved: t.resolved, messages }, firstAt: messages[0]?.at ?? 0 });
    }
    return out
      .sort((a, b) => {
        const x = a.thread;
        const y = b.thread;
        return (
          (x.range ? 0 : 1) - (y.range ? 0 : 1) ||
          (x.range?.from ?? 0) - (y.range?.from ?? 0) ||
          (x.range?.to ?? 0) - (y.range?.to ?? 0) ||
          a.firstAt - b.firstAt ||
          byCodeUnit(x.id, y.id)
        );
      })
      .map((x) => x.thread);
  }

  /** A listed thread's record; throws for an unknown one. */
  private thread(threadId: string): ThreadRecord {
    const t = readThread(threadId, this.threadMap.get(threadId));
    if (!t || !this.threads().some((x) => x.id === threadId)) throw new Error(`no thread ${threadId}`);
    return t;
  }

  private message(t: ThreadRecord, messageId: string): Y.Map<unknown> {
    const v = t.messages.get(messageId);
    if (!readMessage(messageId, v)) throw new Error(`no message ${messageId} in thread ${t.id}`);
    return v as Y.Map<unknown>;
  }

  /** A listed suggestion; throws for an unknown one. */
  private change(id: string): FileTrackedChange {
    const c = this.changes().find((x) => x.id === id);
    if (!c) throw new Error(`no suggestion ${id}`);
    return c;
  }

  /** Deletions cut from insertion `id` no longer name it. */
  private unlink(id: string): void {
    for (const [key, v] of this.changeMap) {
      const d = readChange(key, v);
      if (d?.kind === 'delete' && d.insertion?.id === id) d.map.delete('insertion');
    }
  }

  /** The removed characters of the last transaction on `text`, when they are the edit's (in text order); else null. */
  private removedRuns(text: Y.Text, edit: TextEdit): Run[] | null {
    const ds = this.lastDeletes.get(text);
    if (!ds) return null;
    const index = this.index(text);
    const parts: { order: number; run: Run; text: string }[] = [];
    for (const [client, ranges] of ds.clients) {
      const structs = this.host.ydoc.store.clients.get(client);
      if (!structs) return null;
      for (const range of ranges) {
        for (let k = range.clock; k < range.clock + range.len; ) {
          const s = structs[Y.findIndexSS(structs, k)];
          if (!(s instanceof Y.Item)) return null;
          const end = Math.min(s.id.clock + s.length, range.clock + range.len);
          if (s.parent === text && s.content instanceof Y.ContentString) {
            const p = index.point(client, k);
            if (!p) return null;
            parts.push({ order: p.order, run: [client, k, end - k], text: s.content.str.slice(k - s.id.clock, end - s.id.clock) });
          }
          k = end;
        }
      }
    }
    parts.sort((a, b) => a.order - b.order);
    if (parts.map((p) => p.text).join('') !== edit.removed) return null;
    return joinRuns(
      [],
      parts.map((p) => p.run),
    );
  }

  /** Tombstones holding the edit's removed text at its position, for an edit this copy cannot find. */
  private makeTombstones(text: Y.Text, edit: TextEdit): Run[] {
    text.insert(edit.from, edit.removed);
    const runs = this.index(text).runsAt(edit.from, edit.removed.length);
    text.delete(edit.from, edit.removed.length);
    return runs;
  }

  /**
   * Brings back the deleted characters `runs` of `text`, each stretch right
   * before its deleted item, and writes where they went. Returns the new
   * characters, in text order.
   */
  private revive(tr: Y.Transaction, text: Y.Text, runs: readonly Run[]): Run[] {
    const doc = this.host.ydoc;
    const back: Run[] = [];
    for (const [client, clockStart, length] of runs) {
      for (let k = clockStart; k < clockStart + length; ) {
        const seg = this.segmentFollowed(tr, client, k, clockStart + length - k);
        if (!seg) break;
        const { item, taken } = seg;
        k += taken;
        if (!item.deleted || item.parent !== text) continue;
        const content = item.content instanceof Y.ContentString ? item.content.str : null;
        if (content === null) continue;
        const id = Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID));
        const left = item.left;
        const copy = new Y.Item(id, left, left ? left.lastId : null, item, item.id, text, null, new Y.ContentString(content));
        copy.integrate(tr, 0);
        item.redone = id;
        const key = `${item.id.client}:${item.id.clock}`;
        const value: [number, number, number] = [item.length, id.client, id.clock];
        this.revivedMap.set(key, value);
        this.applied.add(`${key}=${value.join()}`);
        back.push([id.client, id.clock, item.length]);
      }
    }
    if (text._searchMarker) text._searchMarker.length = 0;
    return back;
  }

  /**
   * The item holding the character (client, clock) now, cut so it starts there
   * and holds at most `max` characters. `taken`: how many of the original ids it covers.
   */
  private segmentFollowed(tr: Y.Transaction, client: number, clock: number, max: number): { item: Y.Item; taken: number } | null {
    const doc = this.host.ydoc;
    let c = client;
    let k = clock;
    let left = max;
    for (let hops = 0; hops < 10_000; hops++) {
      if (Y.getState(doc.store, c) <= k) return null;
      const start = Y.getItemCleanStart(tr, Y.createID(c, k));
      if (start.length > left) Y.getItemCleanEnd(tr, doc.store, Y.createID(c, k + left - 1));
      const item = Y.getItem(doc.store, Y.createID(c, k));
      if (!(item instanceof Y.Item)) return null;
      left = Math.min(left, item.length);
      if (item.redone === null) return { item, taken: left };
      c = item.redone.client;
      k = item.redone.clock;
    }
    return null;
  }

  /**
   * Reads reviewRevived into Item.redone. When the entry now names another copy
   * of the characters (two copies brought them back at once, and Yjs kept the
   * other write), the copy `redone` named before is removed. Whoever made that
   * copy: the copy that made it may have been reopened under a new client id
   * since, and then only the copies that read the entry are left to remove it.
   */
  private readRevived(): void {
    const entries: { key: string; old: Id; len: number; to: Id }[] = [];
    for (const [key, v] of this.revivedMap) {
      const old = readKey(key);
      const val = readRevived(v);
      if (!old || !val || this.applied.has(`${key}=${val.join()}`)) continue;
      entries.push({ key, old, len: val[0], to: [val[1], val[2]] });
    }
    if (entries.length === 0) return;
    entries.sort((a, b) => a.to[0] - b.to[0] || a.to[1] - b.to[1]);
    const doc = this.host.ydoc;
    this.host.ydoc.transact((tr) => {
      const losers: Y.Item[] = [];
      for (const e of entries) {
        this.applied.add(`${e.key}=${e.len},${e.to[0]},${e.to[1]}`);
        for (let off = 0; off < e.len; ) {
          const [c, k] = [e.old[0], e.old[1] + off];
          if (Y.getState(doc.store, c) <= k) break;
          const start = Y.getItemCleanStart(tr, Y.createID(c, k));
          if (start.length > e.len - off) Y.getItemCleanEnd(tr, doc.store, Y.createID(c, k + e.len - off - 1));
          const item = Y.getItem(doc.store, Y.createID(c, k));
          const n = Math.min(item.length, e.len - off);
          const target = Y.createID(e.to[0], e.to[1] + off);
          // Only a deleted character of a text, brought back as a character of the same text.
          const targetItem = Y.getState(doc.store, target.client) > target.clock ? Y.getItem(doc.store, target) : null;
          if (item instanceof Y.Item && item.deleted && item.parent instanceof Y.Text && targetItem instanceof Y.Item && targetItem.parent === item.parent) {
            const was = item.redone;
            if (!was || was.client !== target.client || was.clock !== target.clock) {
              if (was && Y.getState(doc.store, was.client) > was.clock) {
                const copy = Y.getItemCleanStart(tr, was);
                if (copy.length > n) Y.getItemCleanEnd(tr, doc.store, Y.createID(was.client, was.clock + n - 1));
                const mine = Y.getItem(doc.store, was);
                if (mine instanceof Y.Item && !mine.deleted && mine.redone === null) losers.push(mine);
              }
              item.redone = target;
            }
          }
          off += n;
        }
      }
      for (const l of losers) l.delete(tr);
      this.gen++;
    }, this.host.origin);
  }

  /**
   * A rejected deletion cut from a pending insertion came back: each run of it
   * that no pending insertion covers is recorded as text typed by that
   * insertion's author at its time, so it is pending again.
   */
  private pendingAgain(fileId: string, text: Y.Text, back: readonly Run[], from: CutFrom): void {
    this.gen++;
    const index = this.index(text);
    const covered = this.resolvedOf(fileId, '', text).filter((r) => r.change.kind === 'insert');
    const offsets: number[] = [];
    for (const [c, k, l] of back) {
      for (let i = 0; i < l; i++) {
        const p = index.point(c, k + i);
        if (!p?.visible) continue;
        const o = p.offset;
        if (!covered.some((r) => r.change.kind === 'insert' && r.change.range.from <= o && o < r.change.range.to)) offsets.push(o);
      }
    }
    offsets.sort((a, b) => a - b);
    const runs: { from: number; to: number }[] = [];
    for (const o of offsets) {
      const last = runs.at(-1);
      if (last && last.to === o) last.to = o + 1;
      else runs.push({ from: o, to: o + 1 });
    }
    const s = text.toString();
    for (const run of runs) {
      this.gen++;
      const ops = trackEdit(
        this.resolvedOf(fileId, '', text).map((r) => r.change),
        { from: run.from, removed: '', inserted: s.slice(run.from, run.to) },
        from.author,
      );
      this.apply(fileId, text, ops, from.author, from.at, []);
    }
  }

  /** Applies trackEdit's ops to the records of one file. `stream`: the removed characters the deletion ops take, in order. */
  private apply(fileId: string, text: Y.Text, ops: readonly TrackOp[], author: string, at: number, stream: Run[]): void {
    let rest = stream;
    const take = (n: number): Run[] => {
      const { taken, rest: r } = takeRuns(rest, n);
      rest = r;
      return taken;
    };
    for (const op of ops) {
      this.gen++;
      const index = this.index(text);
      switch (op.op) {
        case 'add-insert':
          this.changeMap.set(this.host.newId(), newMap({ kind: 'insert', file: fileId, author, at, start: index.idAt(op.range.from), end: index.idAt(op.range.to - 1) }));
          break;
        case 'extend-insert': {
          const v = readChange(op.id, this.changeMap.get(op.id));
          if (v?.kind !== 'insert') break;
          const now = index.range(v.start, v.end);
          if (!now) break;
          // Only the anchor on the side that grew moves.
          if (op.range.from < now.from) v.map.set('start', index.idAt(op.range.from));
          if (op.range.to > now.to) v.map.set('end', index.idAt(op.range.to - 1));
          break;
        }
        case 'split-insert': {
          const v = readChange(op.id, this.changeMap.get(op.id));
          if (v?.kind !== 'insert') break;
          const now = index.range(v.start, v.end);
          if (!now) break;
          const head = op.range.from > now.from;
          const tail = now.to > op.range.to;
          if (!head && !tail) this.changeMap.delete(op.id);
          else if (!head) v.map.set('start', index.idAt(op.range.to));
          else if (!tail) v.map.set('end', index.idAt(op.range.from - 1));
          else {
            const deletions = this.resolvedOf(fileId, '', text).filter(
              (r) => r.record.kind === 'delete' && r.record.insertion?.id === op.id && r.change.kind === 'delete' && r.change.position >= op.range.to,
            );
            const tailId = this.host.newId();
            this.changeMap.set(tailId, newMap({ kind: 'insert', file: fileId, author: v.author, at: v.at, start: index.idAt(op.range.to), end: v.end }));
            v.map.set('end', index.idAt(op.range.from - 1));
            for (const r of deletions) {
              const ins = r.record.kind === 'delete' ? r.record.insertion : undefined;
              if (ins) r.record.map.set('insertion', { id: tailId, author: ins.author, at: ins.at });
            }
          }
          break;
        }
        case 'add-delete': {
          const kept = cutText(op.text, MAX_DELETED_TEXT_LENGTH);
          const runs = takeRuns(take(op.text.length), kept.length).taken;
          if (runs.length === 0) break;
          const insertion = op.insertion ? { id: op.insertion.id, author: name(op.insertion.author), at: op.insertion.at } : undefined;
          this.changeMap.set(this.host.newId(), newMap({ kind: 'delete', file: fileId, author, at, text: kept.slice(0, runsLength(runs)), runs: runsToList(runs), insertion }));
          break;
        }
        case 'extend-delete': {
          const taken = take(op.text.length);
          const v = readChange(op.id, this.changeMap.get(op.id));
          if (v?.kind !== 'delete') break;
          const whole = op.side === 'before' ? op.text + v.text : v.text + op.text;
          const runs = op.side === 'before' ? joinRuns(taken, v.runs) : joinRuns(v.runs, taken);
          const kept = cutText(whole, MAX_DELETED_TEXT_LENGTH);
          const keptRuns = takeRuns(runs, kept.length).taken;
          v.map.set('text', kept.slice(0, runsLength(keptRuns)));
          v.map.set('runs', runsToList(keptRuns));
          break;
        }
        case 'remove':
          this.changeMap.delete(op.id);
          break;
      }
      this.gen++;
    }
  }
}
