import * as Y from 'yjs';

/*
 * Anchors of review records on the characters of a Y.Text.
 *
 * An anchor names one character by its Yjs id (client, clock), as a Yjs
 * relative position does. A point "before" a character is the number of visible
 * characters before it (also when it is deleted: then it sits where its
 * tombstone is); a point "after" it adds one when it is visible. So a range from
 * before its first character to after its last behaves as the trackEdit
 * convention in @core/domain says.
 *
 * Ids follow `Item.redone`, as Y.createAbsolutePositionFromRelativePosition
 * does: a character brought back by an undo, a redo or a rejected deletion is a
 * new Yjs item, and the old one's `redone` names it. Yjs sets `redone` on this
 * copy only; the review section writes the rejections and the undo steps that
 * bring characters back into the document (review.ts, "revived"), and every copy
 * sets `redone` from there, so anchors follow on every copy alike.
 *
 * Resolving is done against a TextIndex: one walk over the text's items, kept
 * while the text is unchanged (the state vector's sum and the visible length
 * tell, both cheap), so reading many anchors costs one walk plus one binary
 * search in the store per anchor.
 */

/** Runs of characters: [client, clock, length] each. */
export type Run = readonly [client: number, clock: number, length: number];

const isClock = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/**
 * The item holding the character with that id now (after every redo), and its offset in the item; null when unknown here.
 * `length`: how many of the characters from that id on are found this way, one after the other from that offset.
 */
export function follow(doc: Y.Doc, client: number, clock: number): { item: Y.Item; diff: number; length: number } | null {
  let c = client;
  let k = clock;
  let length = Infinity;
  for (let hops = 0; hops < 10_000; hops++) {
    if (!isClock(c) || !isClock(k) || Y.getState(doc.store, c) <= k) return null;
    const structs = doc.store.clients.get(c);
    if (!structs) return null;
    const s = structs[Y.findIndexSS(structs, k)];
    if (!(s instanceof Y.Item)) return null;
    const diff = k - s.id.clock;
    length = Math.min(length, s.length - diff);
    if (s.redone === null) return { item: s, diff, length };
    c = s.redone.client;
    k = s.redone.clock + diff;
  }
  return null;
}

/** A cheap fingerprint of a Y.Doc's structs: any insertion anywhere raises it. */
function clockSum(doc: Y.Doc): number {
  let sum = 0;
  for (const structs of doc.store.clients.values()) {
    const last = structs[structs.length - 1];
    if (last) sum += last.id.clock + last.length;
  }
  return sum;
}

/** Where an anchored character is now. */
export interface Point {
  /** Visible characters before it. */
  offset: number;
  visible: boolean;
  /** Its place in the item list, for ordering points at one offset. */
  order: number;
}

/** The items of one Y.Text in list order, with the visible characters before each. */
export class TextIndex {
  private items: Y.Item[] = [];
  private before: number[] = [];
  private pos = new Map<Y.Item, number>();
  private stamp: readonly [number, number] = [-1, -1];
  /** Raised by every rebuild. */
  version = 0;

  constructor(
    readonly doc: Y.Doc,
    readonly text: Y.Text,
  ) {}

  /** Rebuilds when the text may have changed since the last use. Returns whether it did. */
  refresh(): boolean {
    const sum = clockSum(this.doc);
    const length = this.text.length;
    if (sum === this.stamp[0] && length === this.stamp[1]) return false;
    this.rebuild();
    return true;
  }

  private rebuild(): void {
    this.items = [];
    this.before = [];
    this.pos = new Map();
    let n = 0;
    for (let it = this.text._start; it !== null; it = it.right) {
      this.pos.set(it, this.items.length);
      this.items.push(it);
      this.before.push(n);
      if (!it.deleted && it.countable) n += it.length;
    }
    this.before.push(n);
    this.stamp = [clockSum(this.doc), this.text.length];
    this.version++;
  }

  get length(): number {
    return this.before[this.before.length - 1] ?? 0;
  }

  /** The item's place, rebuilding once when it is not known (an item split since the last walk). */
  private place(item: Y.Item): number | undefined {
    let i = this.pos.get(item);
    if (i === undefined) {
      this.rebuild();
      i = this.pos.get(item);
    }
    return i;
  }

  /** Where the character with that id is now, or null when it is not a character of this text. */
  point(client: number, clock: number): Point | null {
    const f = follow(this.doc, client, clock);
    if (!f || f.item.parent !== this.text) return null;
    const i = this.place(f.item);
    if (i === undefined) return null;
    const visible = !f.item.deleted && f.item.countable;
    return { offset: (this.before[i] ?? 0) + (visible ? f.diff : 0), visible, order: i + f.diff / (f.item.length + 1) };
  }

  /** The range from before `start` to after `end`, or null when either is unknown. */
  range(start: readonly [number, number], end: readonly [number, number]): { from: number; to: number } | null {
    const a = this.point(start[0], start[1]);
    const b = this.point(end[0], end[1]);
    if (!a || !b) return null;
    const to = b.offset + (b.visible ? 1 : 0);
    return { from: a.offset, to: Math.max(a.offset, to) };
  }

  /** The index of the item holding the visible character at `offset`. */
  private itemAt(offset: number): number {
    // The first item i with before[i + 1] > offset: it is visible and holds the character.
    let lo = 0;
    let hi = this.items.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.before[mid + 1] ?? 0) > offset) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** The id of the visible character at `offset`. Throws outside the text. */
  idAt(offset: number): [number, number] {
    if (!Number.isInteger(offset) || offset < 0 || offset >= this.length) throw new Error(`no character at ${offset}`);
    const i = this.itemAt(offset);
    const item = this.items[i] as Y.Item;
    return [item.id.client, item.id.clock + offset - (this.before[i] ?? 0)];
  }

  /** The visible characters [from, from + length), as runs in text order. */
  runsAt(from: number, length: number): Run[] {
    const out: [number, number, number][] = [];
    if (length <= 0) return out;
    if (from < 0 || from + length > this.length) throw new Error(`no characters at ${from}..${from + length}`);
    let i = this.itemAt(from);
    let at = from;
    const end = from + length;
    while (at < end && i < this.items.length) {
      const item = this.items[i] as Y.Item;
      i++;
      if (item.deleted || !item.countable) continue;
      const start = this.before[i - 1] ?? 0;
      const diff = at - start;
      const take = Math.min(item.length - diff, end - at);
      const last = out[out.length - 1];
      if (last && last[0] === item.id.client && last[1] + last[2] === item.id.clock + diff) last[2] += take;
      else out.push([item.id.client, item.id.clock + diff, take]);
      at += take;
    }
    return out;
  }
}

/** Runs as stored in a record: a flat list of numbers. */
export function runsToList(runs: readonly Run[]): number[] {
  const out: number[] = [];
  for (const [c, k, l] of runs) out.push(c, k, l);
  return out;
}

/** Runs read from a record, or null when the value is not a well-formed list. */
export function listToRuns(value: unknown): Run[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length % 3 !== 0) return null;
  const out: Run[] = [];
  for (let i = 0; i < value.length; i += 3) {
    const [c, k, l] = [value[i] as unknown, value[i + 1] as unknown, value[i + 2] as unknown];
    if (!isClock(c) || !isClock(k) || !isClock(l) || l === 0) return null;
    out.push([c, k, l]);
  }
  return out;
}

/** The first `n` characters of `runs`, and the rest. */
export function takeRuns(runs: readonly Run[], n: number): { taken: Run[]; rest: Run[] } {
  const taken: Run[] = [];
  const rest: Run[] = [];
  let left = n;
  for (const r of runs) {
    if (left <= 0) {
      rest.push(r);
    } else if (r[2] <= left) {
      taken.push(r);
      left -= r[2];
    } else {
      taken.push([r[0], r[1], left]);
      rest.push([r[0], r[1] + left, r[2] - left]);
      left = 0;
    }
  }
  return { taken, rest };
}

/** Runs joined, adjacent ones merged. */
export function joinRuns(a: readonly Run[], b: readonly Run[]): Run[] {
  const out: [number, number, number][] = a.map((r) => [r[0], r[1], r[2]]);
  for (const r of b) {
    const last = out[out.length - 1];
    if (last && last[0] === r[0] && last[1] + last[2] === r[1]) last[2] += r[2];
    else out.push([r[0], r[1], r[2]]);
  }
  return out;
}

export const runsLength = (runs: readonly Run[]): number => runs.reduce((n, r) => n + r[2], 0);

/** Characters by id, as runs: however many a run says it holds, it costs one entry. Runs of one client are taken not to overlap. */
export class RunSet {
  private readonly starts = new Map<number, Run[]>();

  constructor(runs: readonly Run[]) {
    for (const r of runs) {
      const list = this.starts.get(r[0]);
      if (list) list.push(r);
      else this.starts.set(r[0], [r]);
    }
    for (const list of this.starts.values()) list.sort((a, b) => a[1] - b[1]);
  }

  has(client: number, clock: number): boolean {
    const list = this.starts.get(client);
    if (!list) return false;
    // The last run that begins at or before it.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid] as Run)[1] <= clock) lo = mid + 1;
      else hi = mid;
    }
    const run = list[lo - 1];
    return run !== undefined && clock < run[1] + run[2];
  }
}
