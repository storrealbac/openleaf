// Anchored text for the in-memory ProjectDocument (memory-project-document.ts):
// a text file's characters, each with an id, deleted ones kept as tombstones,
// so review records can anchor to characters and move with the text the way
// Yjs relative positions do (the real adapter is libs/collab-yjs):
//   - a range runs from before its first character to after its last; text
//     typed strictly inside it is inside, text typed at its start or end is not;
//   - text typed at offset p goes after every tombstone that follows the p-th
//     visible character (Yjs skips deleted items before inserting);
//   - a point (a deletion's position) sits before a tombstone;
//   - rejecting a deletion revives its very characters, as a Yjs redo does
//     (relative positions follow redone items).

/** [id, character (one UTF-16 code unit), 1 when deleted]. Treated as immutable. */
export type El = readonly [string, string, 0 | 1];

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

/** The characters of `text` with ids derived from `prefix`: the same on every copy that derives them from the same slot. */
export function derive(text: string, prefix: string): El[] {
  const out: El[] = new Array<El>(text.length);
  for (let i = 0; i < text.length; i++) out[i] = [`${prefix}${i.toString(36)}`, text.charAt(i), 0];
  return out;
}

export const visibleText = (els: readonly El[]): string => {
  let s = '';
  for (const e of els) if (e[2] === 0) s += e[1];
  return s;
};

/** A read-only view with an index, built once per use. */
export class Anchors {
  private readonly index = new Map<string, number>();
  /** before[i]: visible characters before seq index i. */
  private readonly before: Int32Array;
  private readonly visible: string[] = [];

  constructor(readonly els: readonly El[]) {
    this.before = new Int32Array(els.length + 1);
    let n = 0;
    for (let i = 0; i < els.length; i++) {
      const e = els[i] as El;
      this.index.set(e[0], i);
      this.before[i] = n;
      if (e[2] === 0) {
        this.visible.push(e[0]);
        n++;
      }
    }
    this.before[els.length] = n;
  }

  get length(): number {
    return this.visible.length;
  }

  has(id: string): boolean {
    return this.index.has(id);
  }

  /** Seq index of an element, or -1. */
  indexOf(id: string): number {
    return this.index.get(id) ?? -1;
  }

  isGone(id: string): boolean {
    const i = this.indexOf(id);
    return i < 0 || this.els[i]?.[2] === 1;
  }

  /** The id of the visible character at `offset`. Throws outside the text. */
  visibleAt(offset: number): string {
    const id = this.visible[offset];
    if (id === undefined) throw new Error(`no character at ${offset}`);
    return id;
  }

  /** The range from before `start` to after `end`, or null when either is unknown. */
  range(start: string, end: string): { from: number; to: number } | null {
    const a = this.indexOf(start);
    const b = this.indexOf(end);
    if (a < 0 || b < 0) return null;
    const from = this.before[a] ?? 0;
    const to = (this.before[b] ?? 0) + (this.els[b]?.[2] === 0 ? 1 : 0);
    return { from, to: Math.max(from, to) };
  }

  /** The offset before element `id`, or null when unknown. */
  point(id: string): number | null {
    const i = this.indexOf(id);
    return i < 0 ? null : (this.before[i] ?? 0);
  }

  /** Visible characters between seq indexes a and b, inclusive. */
  visibleBetween(a: number, b: number): string[] {
    const out: string[] = [];
    for (let i = Math.max(0, a); i <= b && i < this.els.length; i++) {
      const e = this.els[i] as El;
      if (e[2] === 0) out.push(e[0]);
    }
    return out;
  }
}

/**
 * Replaces `removedLength` visible characters at `from` with `inserted`, as
 * Yjs does: the removed characters become tombstones, the new ones go right
 * before the next visible character. Returns the new sequence and the ids of
 * the removed characters, in order.
 */
export function editEls(els: readonly El[], from: number, removedLength: number, inserted: string, newId: () => string): { els: El[]; removed: string[] } {
  const out = els.slice() as El[];
  const removed: string[] = [];
  let seen = 0;
  if (removedLength > 0) {
    for (let i = 0; i < out.length && seen < from + removedLength; i++) {
      const e = out[i] as El;
      if (e[2] === 1) continue;
      if (seen >= from) {
        out[i] = [e[0], e[1], 1];
        removed.push(e[0]);
      }
      seen++;
    }
  }
  if (inserted.length > 0) {
    let at = out.length;
    seen = 0;
    for (let i = 0; i < out.length; i++) {
      if ((out[i] as El)[2] === 1) continue;
      if (seen === from) {
        at = i;
        break;
      }
      seen++;
    }
    const fresh: El[] = [];
    for (let i = 0; i < inserted.length; i++) fresh.push([newId(), inserted.charAt(i), 0]);
    out.splice(at, 0, ...fresh);
  }
  return { els: out, removed };
}

/** Brings deleted characters back where they are. */
export function revive(els: readonly El[], ids: ReadonlySet<string>): El[] {
  return els.map((e) => (e[2] === 1 && ids.has(e[0]) ? ([e[0], e[1], 0] as El) : e));
}

/** Deletes the visible characters among `ids`. */
export function bury(els: readonly El[], ids: ReadonlySet<string>): El[] {
  return els.map((e) => (e[2] === 0 && ids.has(e[0]) ? ([e[0], e[1], 1] as El) : e));
}

/** Tombstones with `text` inserted right before the visible character at `offset` (a deletion whose characters this copy never had). */
export function insertTombstones(els: readonly El[], offset: number, text: string, newId: () => string): { els: El[]; ids: string[] } {
  let at = els.length;
  let seen = 0;
  for (let i = 0; i < els.length; i++) {
    if ((els[i] as El)[2] === 1) continue;
    if (seen === offset) {
      at = i;
      break;
    }
    seen++;
  }
  const tombs: El[] = [];
  for (let i = 0; i < text.length; i++) tombs.push([newId(), text.charAt(i), 1]);
  const out = els.slice() as El[];
  out.splice(at, 0, ...tombs);
  return { els: out, ids: tombs.map((e) => e[0]) };
}

/** The smallest replacement turning `cur` into `next`, never cutting a surrogate pair. */
export function smallestEdit(cur: string, next: string): { from: number; removedLength: number; inserted: string } | null {
  if (cur === next) return null;
  let start = 0;
  const max = Math.min(cur.length, next.length);
  while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;
  if (start > 0 && isHigh(cur.charCodeAt(start - 1))) start--;
  let end = 0;
  while (end < max - start && cur.charCodeAt(cur.length - 1 - end) === next.charCodeAt(next.length - 1 - end)) end++;
  if (end > 0 && isLow(cur.charCodeAt(cur.length - end))) end--;
  return { from: start, removedLength: cur.length - start - end, inserted: next.slice(start, next.length - end) };
}
