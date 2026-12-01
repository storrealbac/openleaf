export interface TextRange { from: number; to: number }
export interface CutFrom { id: string; author: string; at: number }
export type TrackedChange =
  | { id: string; kind: 'insert'; range: TextRange; author: string; at: number }
  | { id: string; kind: 'delete'; position: number; text: string; author: string; at: number; insertion?: CutFrom };
export interface EditBefore {
  cuts: readonly { id: string; from: number; to: number }[];
  atStart: readonly string[];
  atEnd: readonly string[];
  inside?: readonly number[];
}
export interface TextEdit { from: number; removed: string; inserted: string; before?: EditBefore }
export type TrackOp =
  | { op: 'add-insert'; range: TextRange }
  | { op: 'extend-insert'; id: string; range: TextRange }
  | { op: 'split-insert'; id: string; range: TextRange }
  | { op: 'add-delete'; position: number; text: string; insertion?: CutFrom }
  | { op: 'extend-delete'; id: string; text: string; side: 'before' | 'after' }
  | { op: 'remove'; id: string };

export const MAX_NAME_LENGTH = 200;
export const MAX_COMMENT_LENGTH = 10_000;
export const MAX_QUOTE_LENGTH = 200;
export const MAX_DELETED_TEXT_LENGTH = 100_000;

export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

type Insertion = Extract<TrackedChange, { kind: 'insert' }>;
type Deletion = Extract<TrackedChange, { kind: 'delete' }>;

const NOTHING_BEFORE: EditBefore = { cuts: [], atStart: [], atEnd: [] };

export function beforeEdit(changes: readonly TrackedChange[], from: number, removedLength: number): EditBefore {
  if (removedLength <= 0) return NOTHING_BEFORE;
  const to = from + removedLength;
  const cuts: { id: string; from: number; to: number }[] = [];
  const atStart: string[] = [];
  const atEnd: string[] = [];
  const inside = new Set<number>();
  for (const c of changes) {
    if (c.kind === 'insert') {
      const s = Math.max(from, c.range.from);
      const e = Math.min(to, c.range.to);
      if (s < e) cuts.push({ id: c.id, from: s - from, to: e - from });
    } else if (c.position === from) {
      atStart.push(c.id);
    } else if (c.position === to) {
      atEnd.push(c.id);
    } else if (c.position > from && c.position < to) {
      inside.add(c.position - from);
    }
  }
  cuts.sort((a, b) => a.from - b.from);
  return inside.size === 0 ? { cuts, atStart, atEnd } : { cuts, atStart, atEnd, inside: [...inside].sort((a, b) => a - b) };
}

export function trackEdit(changes: readonly TrackedChange[], edit: TextEdit, author: string): TrackOp[] {
  const ops: TrackOp[] = [];
  const { from, removed, inserted } = edit;
  if (removed.length === 0 && inserted.length === 0) return ops;
  const insertions = new Map<string, Insertion>();
  const deletions = new Map<string, Deletion>();
  for (const c of changes) {
    if (c.kind === 'insert') insertions.set(c.id, c);
    else deletions.set(c.id, c);
  }

  const emptied = new Set<string>();
  let deletedHere = false;
  if (removed.length > 0) {
    const before = edit.before ?? NOTHING_BEFORE;
    const owner: (Insertion | undefined)[] = new Array<Insertion | undefined>(removed.length);
    for (const cut of before.cuts) {
      const ins = insertions.get(cut.id);
      if (!ins) continue;
      for (let i = Math.max(0, cut.from); i < Math.min(removed.length, cut.to); i++) owner[i] = ins;
    }
    const breaks = new Set(before.inside ?? []);
    const parts: { text: string; owner: Insertion | undefined; start: number; end: number }[] = [];
    let broken = false;
    for (let i = 0; i < removed.length; i++) {
      if (breaks.has(i)) broken = true;
      const o = owner[i];
      if (o && o.author === author) continue;
      const last = parts.at(-1);
      if (last && last.owner === o && !broken) {
        last.text += removed.charAt(i);
        last.end = i;
      } else {
        parts.push({ text: removed.charAt(i), owner: o, start: i, end: i });
      }
      broken = false;
    }
    const fits = (d: Deletion | undefined, part: { owner: Insertion | undefined }): d is Deletion =>
      d !== undefined && d.author === author && (d.insertion?.id ?? null) === (part.owner?.id ?? null);
    const first = parts[0];
    const last = parts.at(-1);
    const nextAfter = last && [...breaks].every((b) => b <= last.end) ? before.atEnd[0] : undefined;
    const nextBefore = first && [...breaks].every((b) => b > first.start) ? before.atStart.at(-1) : undefined;
    const endTo = last && nextAfter !== undefined ? [deletions.get(nextAfter)].find((d) => fits(d, last)) : undefined;
    const startTo = first && nextBefore !== undefined && (parts.length > 1 || !endTo) ? [deletions.get(nextBefore)].find((d) => fits(d, first)) : undefined;
    parts.forEach((part, i) => {
      if (i === 0 && startTo) ops.push({ op: 'extend-delete', id: startTo.id, text: part.text, side: 'after' });
      else if (i === parts.length - 1 && endTo) ops.push({ op: 'extend-delete', id: endTo.id, text: part.text, side: 'before' });
      else if (part.owner) ops.push({ op: 'add-delete', position: from, text: part.text, insertion: { id: part.owner.id, author: part.owner.author, at: part.owner.at } });
      else ops.push({ op: 'add-delete', position: from, text: part.text });
    });
    deletedHere = parts.length > 0;
    for (const cut of before.cuts) {
      const ins = insertions.get(cut.id);
      if (!ins || emptied.has(ins.id) || ins.range.from < ins.range.to) continue;
      emptied.add(ins.id);
      ops.push({ op: 'remove', id: ins.id });
    }
  }

  if (inserted.length > 0) {
    const p = from;
    const q = from + inserted.length;
    const range: TextRange = { from: p, to: q };
    const live = [...insertions.values()].filter((c) => !emptied.has(c.id) && c.range.from < c.range.to);
    const cover = live.find((c) => c.range.from <= p && q <= c.range.to);
    if (cover) {
      if (cover.author !== author) ops.push({ op: 'split-insert', id: cover.id, range }, { op: 'add-insert', range });
      return ops;
    }
    const deletionAt = (at: number) => [...deletions.values()].some((d) => d.position === at);
    const endOf = deletedHere || deletionAt(p) ? undefined : live.find((c) => c.author === author && c.range.to === p);
    const startOf = deletionAt(q) ? undefined : live.find((c) => c.author === author && c.range.from === q);
    if (endOf) ops.push({ op: 'extend-insert', id: endOf.id, range: { from: endOf.range.from, to: q } });
    else if (startOf) ops.push({ op: 'extend-insert', id: startOf.id, range: { from: p, to: startOf.range.to } });
    else ops.push({ op: 'add-insert', range });
  }
  return ops;
}
