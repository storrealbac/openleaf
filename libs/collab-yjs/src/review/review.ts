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
import { RunSet, TextIndex, follow, joinRuns, listToRuns, runsLength, runsToList, takeRuns, type Point, type Run } from './anchors';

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
 *       both      seen: { had, gone, accepted, start?, end? }, written by the copy
 *                      that accepts or rejects it, in the change that removes it.
 *                      had: [client, clock, ...], how far that copy had the changes
 *                      of everyone who wrote in the suggestion. Of an insertion:
 *                      gone, the characters it knew to be removed, as runs; start
 *                      and end, as it had them. Absent from what earlier versions
 *                      removed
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
 * A suggestion is resolved as the reviewer's copy has it. What its author adds to
 * it meanwhile (characters typed in it or at its ends, characters removed next to
 * a deletion) would lose its record with it, so the author's copy, when the removal
 * reaches it, makes a suggestion of what the removed record's `seen` says the
 * reviewer had not seen (keepUnseen). So do the characters it removes from its own
 * insertion while that is accepted: they needed no record as long as it was pending,
 * and are a deletion of accepted text now. And when someone types inside an insertion
 * that another copy is resolving, the part after it, which the typing copy made a
 * suggestion of its own, is resolved with the rest by that copy. Only the copy that
 * did it does so, so it is done once; when that copy was closed or reloaded before
 * the removal reached it (another client id), nobody does, and it stays as it is.
 *
 * Two copies may write one anchor of an insertion at once (its author types at its
 * end while someone types inside it), and Yjs keeps one of the two writes. The copy
 * that typed looks whether what it typed is still in a suggestion of its author, or
 * was decided in one, and makes one of what is not; the copy whose split was undone
 * splits again (keepTyped).
 *
 * Old documents have none of these maps: no threads, no suggestions, tracking
 * off. Every record is read field by field, with the limits applied again, and
 * a record that cannot be read or whose anchor cannot be resolved is skipped. A
 * length read from one is another copy's word: runs stay runs, and what is walked
 * character by character is cut to the limits first. A `seen` or a value of
 * reviewRevived that is not one counts as absent.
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
/** A removed character: where it is, its id and itself. */
interface RemovedChar { at: Point; run: Run; text: string }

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

/** `get` reads a field (lastValue: those of a removed record). */
function readChange(id: string, value: unknown, get = (map: Y.Map<unknown>, key: string): unknown => map.get(key)): ChangeRecord | null {
  if (!(value instanceof Y.Map)) return null;
  const map = value as Y.Map<unknown>;
  const kind = get(map, 'kind');
  const file = get(map, 'file');
  const author = get(map, 'author');
  const at = get(map, 'at');
  if (!str(file) || !str(author) || !num(at)) return null;
  if (kind === 'insert') {
    const start = readId(get(map, 'start'));
    const end = readId(get(map, 'end'));
    return start && end ? { kind, id, map, file, author: name(author), at, start, end } : null;
  }
  if (kind === 'delete') {
    const text = get(map, 'text');
    const runs = listToRuns(get(map, 'runs'));
    if (!str(text) || text.length === 0 || !runs) return null;
    const kept = cutText(text, MAX_DELETED_TEXT_LENGTH);
    const out: DeleteRecord = { kind, id, map, file, author: name(author), at, text: kept, runs: takeRuns(runs, kept.length).taken };
    const ins = get(map, 'insertion');
    if (isObject(ins) && str(ins.id) && str(ins.author) && num(ins.at)) out.insertion = { id: ins.id, author: name(ins.author), at: ins.at };
    return out;
  }
  return null;
}

/** Every value `key` of `map` had, the current one first, with the id of its write; of a removed map too (nothing is collected: `gc: false`). */
function* values(map: Y.Map<unknown>, key: string): Generator<{ client: number; clock: number; value: unknown }> {
  for (let item: Y.Item | null = map._map.get(key) ?? null; item !== null; item = item.left) {
    // Yjs joins writes that follow each other into one item.
    const content = item.content.getContent() as unknown[];
    for (let i = content.length - 1; i >= 0; i--) yield { client: item.id.client, clock: item.id.clock + i, value: content[i] };
  }
}

/** A field of a removed record, as it would be had the record stayed. */
function lastValue(map: Y.Map<unknown>, key: string): unknown {
  for (const v of values(map, key)) return v.value;
  return undefined;
}

/** How far a copy had each client's changes: it had those with a clock below. */
type Clocks = ReadonlyMap<number, number>;
const had = (clocks: Clocks, client: number, k: number): boolean => k < (clocks.get(client) ?? 0);

/** What a copy knew of a suggestion it accepted or rejected: how far it had each client's changes and, of an insertion, the characters removed already and its first and last one. */
interface Seen { had: Clocks; gone: RunSet; accepted: boolean; span: { start: Id; end: Id } | null; stored: unknown }

/** A value of `seen` as another copy wrote it: checked whole, null for anything that is not one (it then counts as none). */
function readSeenValue(value: unknown): Seen | null {
  if (!isObject(value) || typeof value.accepted !== 'boolean' || !Array.isArray(value.had) || !Array.isArray(value.gone)) return null;
  const clocks = new Map<number, number>();
  for (let i = 0; i < value.had.length; i += 2) {
    const [c, k] = [value.had[i] as unknown, value.had[i + 1] as unknown];
    if (!clock(c) || !clock(k)) return null;
    clocks.set(c, k);
  }
  const gone = value.gone.length === 0 ? [] : listToRuns(value.gone);
  const [start, end] = [readId(value.start), readId(value.end)];
  return gone && { had: clocks, gone: new RunSet(gone), accepted: value.accepted, span: start && end ? { start, end } : null, stored: value };
}

/** Every `seen` written into a removed suggestion: one for each copy that resolved it. */
function readSeen(map: Y.Map<unknown>): Seen[] {
  return [...values(map, 'seen')].flatMap((v) => readSeenValue(v.value) ?? []);
}

/** What any of them had. */
function anyHad(seen: readonly Seen[]): Clocks {
  const out = new Map<number, number>();
  for (const s of seen) for (const [c, k] of s.had) out.set(c, Math.max(k, out.get(c) ?? 0));
  return out;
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

/** A value of reviewRevived: the characters with clocks [from, to) of a client were brought back as those from `target` on. */
interface Revival { from: number; to: number; target: Id; stamp: string }
/** Values about the same characters of one client. */
interface RevivalGroup { client: number; of: Revival[] }
/** Where characters were brought back, as part of which stretch: `length` characters from `start` on, as one item before the first of them. */
interface Target { client: number; clock: number; start: number; length: number }
/**
 * Which of two copies of a character goes first. A stretch stands where its first character was, so the ones that begin
 * first, and reach furthest, come first: then what is kept of several stretches is in the order it had. Else by id.
 */
const byPlace = (a: Target, b: Target): number => a.start - b.start || b.length - a.length || b.client - a.client || b.clock - a.clock;
/** A value's character `from`. */
const targetOf = (r: Revival, from: number): Target => ({ client: r.target[0], clock: r.target[1] + from - r.from, start: r.from, length: r.to - r.from });
/** As often as that one character can have been brought back by copies that did not know of each other; more is not read (the first by place are). */
const MAX_BROUGHT_BACK = 50;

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
  /** reviewRevived values already read into Item.redone, as "key=value". Not the ones whose characters are not all here. */
  private readonly applied = new Set<string>();
  /** The groups of reviewRevived values that brought the same characters back as different ones. */
  private contested: RevivalGroup[] = [];
  /** The names this copy has recorded edits under. */
  private readonly names = new Set<string>();
  /** Characters this copy removed from a pending insertion of its own name, which needed no record, by the insertion. */
  private readonly cuts = new Map<string, Run[]>();
  /** Insertions this copy made of the end of another one, by that one, with the clock of that. */
  private readonly tails = new Map<string, { id: string; clock: number; head: Id }[]>();
  /**
   * The suggestions under those names, and the ones with a tail, that are gone: how much their resolutions had seen, as
   * last read, and the suggestions made of the rest, and of the cuts.
   */
  private readonly removed = new Map<string, { map: Y.Map<unknown>; seen: number; made: string[] | null; cut: Map<string, { key: string; id: string }> }>();
  /** What this copy typed as suggestions and nobody decided yet, by file and author. */
  private readonly typed = new Map<string, { file: string; author: string; runs: { run: Run; at: number }[] }>();
  /** Insertions whose anchors another copy's changes moved, or that it removed, since keepTyped looked. */
  private readonly moved = new Set<string>();
  /** The deletions keepUnseen made (and followUndo again). */
  private readonly madeDeletions = new Set<string>();
  /** Characters an undo here took out of those, with the deletion they were in. */
  private undone: { of: DeleteRecord; char: RemovedChar }[] = [];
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
    this.names.add(who);
    const after = this.resolvedOf(fileId, '', text);
    const ops = trackEdit(
      after.map((r) => r.change),
      edit,
      who,
    );
    let runs: readonly Run[] = [];
    if (edit.removed.length > 0) runs = removed ?? this.removedRuns(text, edit) ?? (ops.length > 0 ? this.makeTombstones(text, edit) : []);
    // The removed characters that were the author's own pending text need no record (unless another copy is accepting it: keepCuts).
    const own = new Array<boolean>(edit.removed.length).fill(false);
    const authorOf = new Map(after.map((r) => [r.change.id, r.change.author]));
    for (const cut of edit.before?.cuts ?? []) {
      if (authorOf.get(cut.id) !== who) continue;
      for (let i = Math.max(0, cut.from); i < Math.min(own.length, cut.to); i++) own[i] = true;
      this.cuts.set(cut.id, joinRuns(this.cuts.get(cut.id) ?? [], takeRuns(takeRuns(runs, cut.from).rest, cut.to - cut.from).taken));
    }
    if (edit.inserted.length > 0) this.noteTyped(fileId, who, at, this.index(text).runsAt(edit.from, edit.inserted.length));
    if (ops.length === 0) return;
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
        this.noteSeen(c, true);
        this.changeMap.delete(id);
        if (c.kind === 'insert') this.unlink(id);
        this.noteRemoved(id, true);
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
        this.noteSeen(c, false);
        this.changeMap.delete(id);
        this.noteRemoved(id, true);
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
      }
    }, this.host.origin);
    this.followUndo(text);
  }

  /**
   * After an undo or redo here: what it brought back goes out of the deletions keepUnseen made, which are no part of the
   * undo step (its own records the undo manager takes along), and what it removed again comes back into one.
   */
  private followUndo(text: Y.Text): void {
    const shows = (run: Run): boolean => follow(this.host.ydoc, run[0], run[1])?.item.deleted === false;
    const back: { of: DeleteRecord; chars: RemovedChar[] }[] = [];
    for (const key of this.madeDeletions) {
      const d = readChange(key, this.changeMap.get(key));
      if (d?.kind !== 'delete' || this.host.liveText(d.file)?.text !== text) continue;
      const chars = this.charsOf(d, text).filter((x) => shows(x.run));
      if (chars.length > 0) back.push({ of: d, chars });
    }
    const gone = this.undone.filter((x) => this.host.liveText(x.of.file)?.text === text && !shows(x.char.run));
    if (back.length === 0 && gone.length === 0) return;
    this.undone = [...this.undone.filter((x) => !gone.includes(x)), ...back.flatMap(({ of, chars }) => chars.map((char) => ({ of, char })))];
    this.write(() => {
      for (const { of, chars } of back) this.dropFrom(of.id, new Set(chars.map((x) => `${x.run[0]}:${x.run[1]}`)));
      this.gen++;
      for (const of of new Set(gone.map((x) => x.of))) {
        const index = this.index(text);
        const chars = gone.filter((x) => x.of === of).flatMap(({ char }) => {
          const at = index.point(char.run[0], char.run[1]);
          return at ? [{ ...char, at }] : [];
        });
        this.addDeletions(of, text, chars);
      }
    });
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

  private readonly afterTransaction = (tr: Y.Transaction): void => {
    if (!this.destroyed) {
      if (this.contested.length > 0 && tr.deleteSet.clients.size > 0) this.settleRevived(this.contested);
      if (!tr.local) {
        this.keepUnseen();
        this.keepTyped();
      }
    }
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

  private readonly onChanges = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction): void => {
    const ids = new Set<string>();
    for (const e of events) {
      if (e.target === this.changeMap) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) ids.add(k);
      else if (typeof e.path[0] === 'string') {
        ids.add(e.path[0]);
        const keys = (e as Y.YMapEvent<unknown>).keysChanged;
        if (!tr.local && (keys.has('start') || keys.has('end'))) this.moved.add(e.path[0]);
      }
    }
    for (const id of ids) {
      this.touched(`c:${id}`, readChange(id, this.changeMap.get(id))?.file ?? null);
      if (tr.local || this.changeMap.has(id)) continue;
      this.noteRemoved(id);
      this.moved.add(id);
    }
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
   * Reads reviewRevived into Item.redone. Characters may have been brought back
   * more than once, by copies that did not know of each other: one value per key
   * then loses in Yjs, and copies that had different characters of one deletion
   * write different keys. So every value ever written counts (nothing is
   * collected), and of the copies of a character that are in the text one is kept
   * (byPlace), whoever made it and in whatever order the values came; the others
   * are removed. One that is not in the text (removed again, or by an earlier
   * version's rule) never stands in the way of one that is.
   */
  private readRevived(): void {
    const byClient = new Map<number, Revival[]>();
    let fresh = false;
    for (const key of this.revivedMap.keys()) {
      const old = readKey(key);
      if (!old) continue;
      const list = byClient.get(old[0]) ?? [];
      byClient.set(old[0], list);
      for (const { value } of values(this.revivedMap, key)) {
        const val = readRevived(value);
        if (!val) continue;
        const stamp = `${key}=${val.join()}`;
        fresh ||= !this.applied.has(stamp);
        list.push({ from: old[1], to: old[1] + val[0], target: [val[1], val[2]], stamp });
      }
    }
    if (!fresh) return;
    // Values about the same characters, in groups; one alone that was read already needs nothing.
    const groups: RevivalGroup[] = [];
    for (const [client, list] of byClient) {
      list.sort((x, y) => byPlace(targetOf(x, x.from), targetOf(y, y.from)));
      let end = -1;
      for (const r of list) {
        if (r.from >= end) groups.push({ client, of: [] });
        groups.at(-1)?.of.push(r);
        end = Math.max(end, r.to);
      }
    }
    const contested = new Set(groups.filter((g) => new Set(g.of.map((r) => `${r.target[0]}:${r.target[1] - r.from}`)).size > 1));
    this.contested = [...contested];
    this.settleRevived([...contested, ...groups.filter((g) => !contested.has(g) && g.of.some((r) => !this.applied.has(r.stamp)))]);
  }

  private settleRevived(groups: readonly RevivalGroup[]): void {
    this.host.ydoc.transact((tr) => {
      // A character brought back twice may have been brought back again since, so one answer can change another.
      for (let round = 0, changed = true; changed && round < 20; round++) {
        changed = false;
        for (const { client, of } of groups) {
          let complete = true;
          // Cut where one of the values begins or ends.
          const cuts = [...new Set(of.flatMap((r) => [r.from, r.to]))].sort((x, y) => x - y);
          let open: Revival[] = [];
          let next = 0;
          for (const [j, from] of cuts.entries()) {
            const to = cuts[j + 1];
            if (to === undefined) break;
            open = open.filter((r) => r.to > from);
            for (; next < of.length && of[next]?.from === from; next++) if (open.length < MAX_BROUGHT_BACK) open.push(of[next] as Revival);
            if (open.length === 0) continue;
            const kept = this.keepOne(tr, client, from, to - from, open.map((r) => targetOf(r, from)));
            changed ||= kept.changed;
            complete &&= kept.complete;
          }
          if (complete) for (const r of of) this.applied.add(r.stamp);
        }
        if (changed) this.gen++;
      }
    }, this.host.origin);
  }

  /** The characters (client, from) on, `length` of them, were brought back as those from each of `targets` on: keeps one of each. `changed`: anything did; `complete`: they were all here. */
  private keepOne(tr: Y.Transaction, client: number, from: number, length: number, targets: readonly Target[]): { changed: boolean; complete: boolean } {
    const doc = this.host.ydoc;
    const store = doc.store;
    let changed = false;
    let complete = true;
    for (let off = 0; off < length; ) {
      const k = from + off;
      if (Y.getState(store, client) <= k) return { changed, complete: false };
      const item = Y.getItemCleanStart(tr, Y.createID(client, k));
      let n = Math.min(length - off, item.length);
      if (item instanceof Y.Item && item.parent instanceof Y.Text) {
        if (!item.deleted) complete = false;
        const copies: { target: Target; now: Id; visible: boolean }[] = [];
        for (const t of targets) {
          const now = follow(doc, t.client, t.clock + off);
          if (!now) complete = false;
          // Only a character of the same text.
          if (!now || now.item.parent !== item.parent || now.item === item) continue;
          n = Math.min(n, now.length);
          copies.push({ target: t, now: [now.item.id.client, now.item.id.clock + now.diff], visible: !now.item.deleted && now.item.countable });
        }
        const best = copies.sort((x, y) => Number(y.visible) - Number(x.visible) || byPlace(x.target, y.target))[0];
        if (best && item.deleted) {
          if (item.length > n) Y.getItemCleanEnd(tr, store, Y.createID(client, k + n - 1));
          const old = Y.getItem(store, Y.createID(client, k)) as Y.Item;
          const to = Y.createID(best.target.client, best.target.clock + off);
          if (!Y.compareIDs(old.redone, to)) {
            old.redone = to;
            changed = true;
          }
          for (const c of copies) {
            if (!c.visible || c.now.join() === best.now.join()) continue;
            const copy = Y.getItemCleanStart(tr, Y.createID(c.now[0], c.now[1]));
            if (copy.length > n) Y.getItemCleanEnd(tr, store, Y.createID(c.now[0], c.now[1] + n - 1));
            Y.getItem(store, Y.createID(c.now[0], c.now[1])).delete(tr);
            changed = true;
          }
        }
      }
      off += n;
    }
    return { changed, complete };
  }

  /**
   * A rejected deletion cut from a pending insertion came back: each run of it
   * that no pending insertion covers is recorded as text typed by that
   * insertion's author at its time, so it is pending again.
   */
  private pendingAgain(fileId: string, text: Y.Text, back: readonly Run[], from: CutFrom): void {
    this.gen++;
    const s = text.toString();
    for (const run of this.stretches(text, back, this.resolvedOf(fileId, '', text))) {
      this.gen++;
      const ops = trackEdit(
        this.resolvedOf(fileId, '', text).map((r) => r.change),
        { from: run.from, removed: '', inserted: s.slice(run.from, run.to) },
        from.author,
      );
      this.apply(fileId, text, ops, from.author, from.at, []);
    }
  }

  /** Where the visible characters of `runs` are, joined into stretches, without those a pending insertion of `pending` covers. */
  private stretches(text: Y.Text, runs: readonly Run[], pending: readonly Resolved[]): TextRange[] {
    const index = this.index(text);
    const offsets: number[] = [];
    for (const [c, k, l] of runs) {
      for (let i = 0; i < l; i++) {
        const p = index.point(c, k + i);
        if (!p?.visible) continue;
        const o = p.offset;
        if (!pending.some((r) => r.change.kind === 'insert' && r.change.range.from <= o && o < r.change.range.to)) offsets.push(o);
      }
    }
    offsets.sort((a, b) => a - b);
    const out: TextRange[] = [];
    for (const o of offsets) {
      const last = out.at(-1);
      if (last && last.to === o) last.to = o + 1;
      else out.push({ from: o, to: o + 1 });
    }
    return out;
  }

  // --- suggestions resolved on another copy while their author adds to them here ---

  /**
   * Into a suggestion about to be resolved: how far this copy has the changes of everyone who wrote in it, as
   * [client, clock, ...], and the characters of an insertion that it knows to be removed, as runs. Read back
   * from the removed record (readSeen) by the copies that wrote in it, which know by it what this one had not seen.
   */
  private noteSeen(c: ChangeRecord, accepted: boolean): void {
    const clients = new Set<number>();
    const gone: Run[] = [];
    if (c.kind === 'insert') {
      for (const { item, from, to } of this.span(c.start, c.end)) {
        clients.add(item.id.client);
        if (item.deleted) gone.push([item.id.client, item.id.clock + from, to - from]);
      }
    }
    for (const key of c.kind === 'insert' ? ['start', 'end'] : ['runs']) for (const v of values(c.map, key)) clients.add(v.client);
    const store = this.host.ydoc.store;
    c.map.set('seen', { had: [...clients].flatMap((client) => [client, Y.getState(store, client)]), gone: runsToList(joinRuns([], gone)), accepted, ...(c.kind === 'insert' ? { start: c.start, end: c.end } : {}) });
  }

  /** Suggestion `id` is gone; when this copy wrote in it, keepUnseen looks at what those who resolved it had seen. `here`: this copy removed it, so nothing in it was unseen. */
  private noteRemoved(id: string, here = false): void {
    const content = this.changeMap._map.get(id)?.content;
    const c = content instanceof Y.ContentType ? readChange(id, content.type, lastValue) : null;
    if (c && (this.names.has(c.author) || this.tails.has(id))) this.removed.set(id, { map: c.map, seen: 0, made: here ? [] : null, cut: new Map() });
  }

  /**
   * After another copy's changes: what this copy did in a suggestion that another copy resolved without having seen it.
   * What it added to one under its own name becomes a suggestion anew; what it removed from an insertion of its own that
   * was accepted becomes a deletion; the tail it split off (someone typed inside) is resolved with the rest. Only the copy
   * that did it does this (the characters bear its client id; the others it remembers), so it is done once. A `seen` may
   * arrive after the removal itself (an update whose base was missing), and a second person's, who resolved it too, after
   * the first one's: what was made then shrinks to what none of them had seen.
   */
  private keepUnseen(): void {
    for (const [id, r] of this.removed) {
      // Values only ever come, so their number tells whether one is new.
      const count = [...values(r.map, 'seen')].length;
      if (count === r.seen) continue;
      r.seen = count;
      const seen = readSeen(r.map);
      if (seen.length === 0) continue;
      const c = readChange(id, r.map, lastValue);
      const live = c && this.host.liveText(c.file);
      if (!c || !live) continue;
      this.write(() => {
        if (this.names.has(c.author)) {
          const made = r.made ?? [];
          const all = anyHad(seen);
          if (r.made === null) this.suggest(c, live.text, all, c, null, made);
          else for (const key of [...made]) {
            const now = readChange(key, this.changeMap.get(key));
            if (now) this.suggest(now, live.text, all, c, key, made);
          }
          r.made = made;
          if (c.kind === 'insert') this.keepCuts(c, live.text, seen, r.cut);
        }
        for (const tail of this.tails.get(id) ?? []) {
          const blind = seen.find((x) => !had(x.had, this.host.ydoc.clientID, tail.clock));
          const t = blind && readChange(tail.id, this.changeMap.get(tail.id));
          if (!t) continue;
          // As if it had been resolved itself: the author's copy looks at it in turn.
          t.map.set('seen', blind.stored);
          this.changeMap.delete(tail.id);
          this.unlink(tail.id);
          if (this.names.has(t.author) || this.tails.has(tail.id)) this.removed.set(tail.id, { map: t.map, seen: 0, made: null, cut: new Map() });
        }
      });
    }
  }

  private noteTyped(file: string, author: string, at: number, runs: readonly Run[]): void {
    const key = `${file}\n${author}`;
    const of = this.typed.get(key) ?? { file, author, runs: [] };
    this.typed.set(key, of);
    for (const run of runs) {
      const last = of.runs.at(-1);
      if (last && last.run[0] === run[0] && last.run[1] + last.run[2] === run[1]) last.run = [run[0], last.run[1], last.run[2] + run[2]];
      else of.runs.push({ run, at });
    }
  }

  /**
   * After another copy moved an anchor of an insertion under this copy's name, or removed one: two copies may have written
   * one anchor at once (Yjs keeps the write of the higher client id), and then characters typed here may be in no
   * suggestion of their author any more, undecided. They become one. And where this copy split an insertion, and the
   * author's anchor undid that, it is split again.
   */
  private keepTyped(): void {
    const ids = [...this.moved];
    this.moved.clear();
    const files = new Set<string>();
    for (const id of ids) {
      const value = this.changeMap._map.get(id)?.content;
      const c = value instanceof Y.ContentType ? readChange(id, value.type, lastValue) : null;
      if (c?.kind !== 'insert') continue;
      if (this.names.has(c.author)) files.add(c.file);
      const live = this.tails.has(id) && this.changeMap.has(id) ? this.host.liveText(c.file) : null;
      if (live) this.write(() => this.splitAgain(c, this.index(live.text)));
    }
    for (const of of this.typed.values()) {
      const live = files.has(of.file) ? this.host.liveText(of.file) : null;
      if (live) this.write(() => this.markTyped(of, live.text));
    }
  }

  private splitAgain(c: InsertRecord, index: TextIndex): void {
    const range = index.range(c.start, c.end);
    if (!range) return;
    const inside = (this.tails.get(c.id) ?? []).flatMap((tail) => {
      const t = readChange(tail.id, this.changeMap.get(tail.id));
      const at = t?.kind === 'insert' ? index.range(t.start, t.end) : null;
      return t?.kind === 'insert' && at && range.from < at.from && at.from < range.to ? [{ t, at, head: tail.head }] : [];
    });
    inside.sort((p, q) => p.at.from - q.at.from);
    const [first, last] = [inside[0], inside.at(-1)];
    if (!first || !last) return;
    if (range.to > last.at.to) last.t.map.set('end', c.end);
    c.map.set('end', first.head);
  }

  private markTyped(of: { file: string; author: string; runs: { run: Run; at: number }[] }, text: Y.Text): void {
    this.gen++;
    const doc = this.host.ydoc;
    const index = this.index(text);
    const covered = this.resolvedOf(of.file, '', text).filter((r) => r.change.kind === 'insert' && r.change.author === of.author);
    // In text order, as resolvedOf lists them; those that meet are one.
    const ranges: TextRange[] = [];
    for (const { change } of covered) {
      if (change.kind !== 'insert') continue;
      const last = ranges.at(-1);
      if (last && change.range.from <= last.to) last.to = Math.max(last.to, change.range.to);
      else ranges.push({ ...change.range });
    }
    const isCovered = (offset: number): boolean => {
      let lo = 0;
      let hi = ranges.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((ranges[mid]?.from ?? 0) <= offset) lo = mid + 1;
        else hi = mid;
      }
      return offset < (ranges[lo - 1]?.to ?? 0);
    };
    const order = (id: Id | undefined): number => (id && index.point(id[0], id[1])?.order) ?? NaN;
    // What was decided: as the one who decided it had it; as widely as it ever was when that is not said (an earlier version).
    const decided = [...this.removed.values()].flatMap((r) => {
      const c = readChange('', r.map, lastValue);
      if (c?.kind !== 'insert' || c.file !== of.file || c.author !== of.author) return [];
      const seen: (Seen | null)[] = readSeen(r.map);
      return (seen.length > 0 ? seen : [null]).map((s) => {
        const spans = s?.span ? [s.span] : [];
        const starts = spans.length > 0 ? spans.map((x) => order(x.start)) : [...values(r.map, 'start')].map((v) => order(readId(v.value) ?? undefined));
        const ends = spans.length > 0 ? spans.map((x) => order(x.end)) : [...values(r.map, 'end')].map((v) => order(readId(v.value) ?? undefined));
        return { seen: s, from: Math.min(...starts.filter((x) => !Number.isNaN(x))), to: Math.max(...ends.filter((x) => !Number.isNaN(x))) };
      });
    });
    const lost: { run: Run; at: number }[] = [];
    const left: { run: Run; at: number }[] = [];
    for (const { run, at } of of.runs) {
      for (let k = run[1]; k < run[1] + run[2]; k++) {
        const one: Run = [run[0], k, 1];
        const p = index.point(run[0], k);
        if (p?.visible && !isCovered(p.offset)) {
          // As the one who decided may have had it: as it was typed, or as an undo brought it back.
          const ids: Id[] = [];
          for (let id: Id | null = [run[0], k]; id && ids.length < 100; ) {
            ids.push(id);
            const item: unknown = Y.getItem(doc.store, Y.createID(id[0], id[1]));
            id = item instanceof Y.Item && item.redone ? [item.redone.client, item.redone.clock + id[1] - item.id.clock] : null;
          }
          const by = decided.find(({ seen, from, to }) => from <= p.order && p.order <= to && (!seen || ids.some(([c, i]) => had(seen.had, c, i))));
          if (by?.seen) continue;
          if (!by) lost.push({ run: one, at });
        }
        const last = left.at(-1);
        if (last && last.run[0] === one[0] && last.run[1] + last.run[2] === k) last.run = [one[0], last.run[1], last.run[2] + 1];
        else left.push({ run: one, at });
      }
    }
    of.runs = left;
    for (const r of this.stretches(text, lost.map((x) => x.run), covered)) {
      this.changeMap.set(this.host.newId(), newMap({ kind: 'insert', file: of.file, author: of.author, at: lost[0]?.at ?? 0, start: index.idAt(r.from), end: index.idAt(r.to - 1) }));
    }
    this.gen++;
  }

  /**
   * The characters this copy removed from insertion `c` become deletions when someone accepted it with them in it, and
   * nobody who saw them in it rejected it. `made`: for each that did, the deletion and the character's id in it.
   */
  private keepCuts(c: ChangeRecord, text: Y.Text, seen: readonly Seen[], made: Map<string, { key: string; id: string }>): void {
    const index = this.index(text);
    const dropped = new Set<string>();
    const wanted = new Map<string, { of: string; id: string; at: Point; run: Run; text: string }>();
    for (const [client, start, length] of this.cutsOf(c.id)) {
      for (let k = start; k < start + length; k++) {
        const of = `${client}:${k}`;
        const saw = seen.filter((s) => had(s.had, client, k) && !s.gone.has(client, k));
        const before = made.get(of);
        if (saw.length === 0 || saw.some((s) => !s.accepted)) {
          if (before) dropped.add(before.id);
          continue;
        }
        // Removed still: an undo may have brought it back (and a redo removed that).
        const now = follow(this.host.ydoc, client, k);
        if (before || !now?.item.deleted || now.item.parent !== text || !(now.item.content instanceof Y.ContentString)) continue;
        const run: Run = [now.item.id.client, now.item.id.clock + now.diff, 1];
        const at = index.point(run[0], run[1]);
        const id = `${run[0]}:${run[1]}`;
        if (at) wanted.set(id, { of, id, at, run, text: now.item.content.str.charAt(now.diff) });
      }
    }
    if (dropped.size > 0) for (const key of new Set([...made.values()].map((m) => m.key))) this.dropFrom(key, dropped);
    this.gen++;
    for (const { key, chars } of this.addDeletions(c, text, [...wanted.values()])) for (const x of chars) made.set(x.of, { key, id: x.id });
  }

  /** The characters of a deletion that this copy knows, each by itself. */
  private charsOf(d: DeleteRecord, text: Y.Text): RemovedChar[] {
    const index = this.index(text);
    const out: RemovedChar[] = [];
    let i = 0;
    for (const [c, k, l] of d.runs) {
      for (let j = 0; j < l; j++, i++) {
        const at = index.point(c, k + j);
        if (at) out.push({ at, run: [c, k + j, 1], text: d.text.charAt(i) });
      }
    }
    return out;
  }

  /** Makes deletions of removed characters, under the name and time of `like`: one for each block of them. */
  private addDeletions<C extends RemovedChar>(like: ChangeRecord, text: Y.Text, chars: readonly C[]): { key: string; chars: C[] }[] {
    const pending = this.resolvedOf(like.file, '', text).filter((r) => r.change.kind === 'delete');
    const blocks: { at: Point; chars: C[] }[] = [];
    for (const x of [...chars].sort((p, q) => p.at.order - q.at.order)) {
      const last = blocks.at(-1);
      // One block as long as no character of the text, and of no other pending deletion, lies between.
      if (last && last.at.offset === x.at.offset && !pending.some((r) => r.order > last.at.order && r.order < x.at.order)) {
        last.chars.push(x);
        last.at = x.at;
      } else {
        blocks.push({ at: x.at, chars: [x] });
      }
    }
    // A deletion cut from an insertion names it only while that one is pending.
    const insertion = like.kind === 'delete' && like.insertion && this.changeMap.has(like.insertion.id) ? like.insertion : undefined;
    const made = blocks.map((block) => ({ key: this.host.newId(), chars: block.chars }));
    for (const { key, chars: of } of made) {
      const runs = runsToList(joinRuns([], of.map((x) => x.run)));
      this.changeMap.set(key, newMap({ kind: 'delete', file: like.file, author: like.author, at: like.at, text: of.map((x) => x.text).join(''), runs, insertion }));
      this.madeDeletions.add(key);
    }
    this.gen++;
    return made;
  }

  /** What this copy removed from insertion `id`, and from the ones made of what a resolution of it had not seen. */
  private cutsOf(id: string): Run[] {
    return [...(this.cuts.get(id) ?? []), ...(this.removed.get(id)?.made ?? []).flatMap((key) => this.cutsOf(key))];
  }

  /** Takes characters out of a pending deletion; it goes when none is left. */
  private dropFrom(key: string, ids: ReadonlySet<string>): void {
    const d = readChange(key, this.changeMap.get(key));
    if (d?.kind !== 'delete') return;
    let text = '';
    const runs: Run[] = [];
    let at = 0;
    for (const [client, k, l] of d.runs) {
      for (let i = 0; i < l; i++, at++) {
        if (ids.has(`${client}:${k + i}`)) continue;
        text += d.text.charAt(at);
        runs.push([client, k + i, 1]);
      }
    }
    if (text === '') this.changeMap.delete(key);
    else if (text !== d.text) {
      d.map.set('text', text);
      d.map.set('runs', runsToList(joinRuns([], runs)));
    }
  }

  /**
   * Makes suggestions, listed in `made`, of what a copy with the clocks `seen` had not seen in `c`. With `key` (the record
   * of `c`, made here before) the first of them is that record, changed, and it goes when nothing is left. `resolved`:
   * the suggestion that was resolved.
   */
  private suggest(c: ChangeRecord, text: Y.Text, seen: Clocks, resolved: ChangeRecord, key: string | null, made: string[]): void {
    this.gen++;
    let parts: Record<string, unknown>[];
    if (c.kind === 'insert') {
      const index = this.index(text);
      const pending = key === null ? this.resolvedOf(c.file, '', text) : [];
      parts = this.stretches(text, this.unseen(c.start, c.end, seen), pending).map((r) => ({ start: index.idAt(r.from), end: index.idAt(r.to - 1) }));
    } else {
      parts = this.unseenRemoved(c, seen, resolved).map((d) => ({ text: d.text, runs: runsToList(d.runs) }));
    }
    if (key !== null) {
      const [first, ...more] = parts;
      for (const [k, v] of Object.entries(first ?? {})) c.map.set(k, v);
      if (!first) this.changeMap.delete(key);
      parts = more;
    }
    // A deletion cut from an insertion names it only while that one is pending.
    const insertion = c.kind === 'delete' && c.insertion && this.changeMap.has(c.insertion.id) ? c.insertion : undefined;
    for (const part of parts) {
      const id = this.host.newId();
      this.changeMap.set(id, newMap({ kind: c.kind, file: c.file, author: c.author, at: c.at, ...part, insertion }));
      made.push(id);
      if (c.kind === 'delete') this.madeDeletions.add(id);
    }
    this.gen++;
  }

  /**
   * The items from the character `start` to the character `end` of a text, each with the part of it that lies between
   * (offsets into it); the deleted ones too, and those right after the end (a character brought back stands before what
   * it was).
   */
  private *span(start: Id, end: Id): Generator<{ item: Y.Item; from: number; to: number }> {
    const first = follow(this.host.ydoc, start[0], start[1]);
    const last = follow(this.host.ydoc, end[0], end[1]);
    if (!first || !last) return;
    let after = false;
    for (let item: Y.Item | null = first.item; item !== null && !(after && !item.deleted); item = item.right) {
      yield { item, from: item === first.item ? first.diff : 0, to: item === last.item ? last.diff + 1 : item.length };
      after ||= item === last.item;
    }
  }

  /** The visible characters from `start` to `end` that this copy wrote and a copy with the clocks `seen` did not have. */
  private unseen(start: Id, end: Id, seen: Clocks): Run[] {
    const doc = this.host.ydoc;
    const out: Run[] = [];
    /** Characters brought back that the other copy had as the ones they were before. */
    const back = new Set<string>();
    for (const { item, from, to } of this.span(start, end)) {
      const { client, clock: k } = item.id;
      const mine = !item.deleted && item.countable && client === doc.clientID;
      if (!mine && item.redone === null) continue;
      for (let i = from; i < to; i++) {
        const known = had(seen, client, k + i);
        if (mine && !known) out.push([client, k + i, 1]);
        const now = known && item.redone !== null ? follow(doc, client, k + i) : null;
        if (now) back.add(`${now.item.id.client}:${now.item.id.clock + now.diff}`);
      }
    }
    return out.filter(([c, k]) => !back.has(`${c}:${k}`));
  }

  /**
   * The removed characters of deletion `d`, in blocks, that a copy with the clocks `seen` did not have in `resolved`, the
   * record it resolved. None unless this copy was the last to add to that one. Not the characters that are back in the text.
   */
  private unseenRemoved(d: DeleteRecord, seen: Clocks, resolved: ChangeRecord): { text: string; runs: Run[] }[] {
    const doc = this.host.ydoc;
    const written = [...values(resolved.map, 'runs')];
    if (written[0]?.client !== doc.clientID) return [];
    const theirs = listToRuns(written.find((v) => had(seen, v.client, v.clock))?.value) ?? [];
    const known = new RunSet(takeRuns(theirs, MAX_DELETED_TEXT_LENGTH).taken);
    const out: { text: string; runs: Run[] }[] = [];
    let block: { text: string; runs: Run[] } | null = null;
    let at = 0;
    for (const [c, k, l] of d.runs) {
      for (let i = 0; i < l; i++, at++) {
        if (known.has(c, k + i) || !follow(doc, c, k + i)?.item.deleted) {
          block = null;
          continue;
        }
        if (!block) out.push((block = { text: '', runs: [] }));
        block.text += d.text.charAt(at);
        block.runs.push([c, k + i, 1]);
      }
    }
    for (const x of out) x.runs = joinRuns([], x.runs);
    return out;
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
            const { store, clientID } = this.host.ydoc;
            this.tails.set(op.id, [...(this.tails.get(op.id) ?? []), { id: tailId, clock: Y.getState(store, clientID), head: index.idAt(op.range.from - 1) }]);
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
          // Emptied here; another copy may be accepting it.
          if (this.cuts.has(op.id)) this.noteRemoved(op.id, true);
          break;
      }
      this.gen++;
    }
  }
}
