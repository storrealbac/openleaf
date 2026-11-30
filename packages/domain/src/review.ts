/*
 * Comments and track changes (M4b): the pure rules of what a tracked edit does
 * to the pending suggestions of one file.
 *
 * The text is always the real text: a pending insertion is in it, a pending
 * deletion is out of it and keeps its removed text. Suggestions are anchored to
 * the text by the adapter (Yjs relative positions in libs/collab-yjs), so they
 * move as people type.
 *
 * CONVENTION: what trackEdit (and DocumentReview.record) is given.
 *
 *   `changes` are the file's pending suggestions AS THEY ARE AFTER THE EDIT WAS
 *   APPLIED: every anchored range has already moved. Insertions whose text the
 *   edit removed are included, with an empty range. Anchors behave as Yjs
 *   relative positions on characters do:
 *     - an insertion's range runs from before its first character to after its
 *       last, so text typed strictly inside it is inside, and text typed exactly
 *       at its start or end is outside (unless the start character itself was
 *       deleted: then text typed there lands inside);
 *     - a deletion's position sits before its first removed character (a
 *       tombstone). Text typed at that position goes after the removed text
 *       (Yjs inserts after the deleted items there), and the position does not
 *       move;
 *     - ranges of different insertions never overlap, and each deletion's
 *       characters stay one block, with no visible character and no other
 *       pending deletion's character between them (the rules keep both so);
 *     - `changes` are in text order; deletions at one position in the order of
 *       their characters (the order their text would come back).
 *
 *   `edit.before` carries what the anchors no longer show, read by the adapter
 *   from the suggestions JUST BEFORE it applied the edit (beforeEdit does it):
 *   which removed characters lay inside which pending insertion, which pending
 *   deletions sat at either end of the removed text, and where pending
 *   deletions sat inside it. Without it the removed text counts as old text
 *   touching no deletion.
 *
 *   Worked example 1, typing. "The big cat" with Ada's pending insertion "big "
 *   at [4, 8). Ada types "x" at 6: the adapter's range is now [4, 9), so
 *   trackEdit gets changes [insert 4..9] and edit {from 6, removed '', inserted
 *   'x'}: the range already covers it, no op. Had she typed at 8 (the end), the
 *   range would still be [4, 8): the new text touches it, so the op is
 *   extend-insert to [4, 9), and a word typed letter by letter is one insertion.
 *
 *   Worked example 2, removing. Same text; Ada selects "g cat" at [6, 11) and
 *   deletes it. Before applying, the adapter calls beforeEdit(changes, 6, 5):
 *   {cuts: [{id, from 0, to 2}] ("g " was inside her insertion), atStart: [],
 *   atEnd: []}. After, the text is "The bi" and her range is [4, 6). trackEdit
 *   gets that range and {from 6, removed 'g cat', inserted '', before}: "g "
 *   needs no record, "cat" becomes add-delete at 6. Without `before`, nothing
 *   would tell "g " (hers, gone) from old text.
 *
 * RULES (the plan's, with what they need made explicit):
 *   1. Typed text covered by a pending insertion of the same author: no op (the
 *      range already covers it). Covered by another author's: that insertion is
 *      split around it (split-insert) and the text is a new suggestion.
 *   2. Typed text touching a pending insertion of the same author: extend-insert
 *      (the anchors leave it out), only when no pending deletion sits between
 *      them (at the junction). Otherwise add-insert.
 *   3. Removed text inside a pending insertion of the same author: no record; an
 *      insertion the edit left empty is removed (any author's: a deletion cut
 *      from it keeps its text, see 4).
 *   4. Any other removed text becomes a tracked deletion. Text cut from another
 *      author's pending insertion is a deletion of its own that names that
 *      insertion (`insertion`), so that rejecting the insertion drops it and
 *      rejecting it makes the text pending again; old text is a deletion with
 *      no `insertion`. extend-delete when it touches a pending deletion by the
 *      same author, from the same insertion or none, at the same position
 *      (backspace extends before, forward delete after), and only the deletion
 *      right next to the removed text: no other pending deletion between; else
 *      add-delete.
 *   5. Removed text spanning several of these is split in order, each part by
 *      its rule; parts of the same kind left adjacent once own pending text is
 *      gone are one part, unless a pending deletion sat between them (`inside`):
 *      then they are two, so every deletion stays one block and "b", "X", "c"
 *      come back in reading order whatever is rejected first. Deletion ops come
 *      in the order of their text.
 *   6. A replacement is its removal, then its insertion.
 *
 * WHAT THE ADAPTER DOES WITH EACH OP (and what accept and reject do):
 *   add-insert      a new insertion by the edit's author, at the edit's time
 *   extend-insert   the insertion now covers `range` (its old range and the new text);
 *                   best moving only the anchor on the side that grew: the other may sit
 *                   on a tombstone whose text a deletion cut from it holds, which then
 *                   comes back inside it (moving both is also correct: the reject rule
 *                   below records that text again)
 *   split-insert    the insertion keeps the part before `range` (the new text), its end
 *                   anchored to the last character before `range`; a new
 *                   insertion, same author and time, takes the part after; a part that
 *                   would be empty is not kept. Deletions cut from it that lie after
 *                   `range` now name the new insertion
 *   add-delete      a new deletion at `position` holding the next `text.length` removed
 *                   characters that are not own pending text (the ops consume them in
 *                   order); deletions at one position keep the order of their characters
 *   extend-delete   the text is added before or after the kept text, the anchor moved to
 *                   the new first character when `before`
 *   remove          the suggestion goes
 *   accept(insert)  the record goes; deletions cut from it no longer name it
 *   accept(delete)  the record goes
 *   reject(insert)  its text is removed; deletions cut from it go too
 *   reject(delete)  its text comes back where it was: its very characters, so ranges
 *                   anchored on them (a comment, the insertion it was cut from) cover
 *                   it again. When it names an insertion, each run of the text that no
 *                   pending insertion covers then is recorded as text typed by that
 *                   insertion's author at its time (rules 1 and 2), so it is pending again
 */

export interface TextRange { from: number; to: number }   // offsets in the file's text now; from <= to
/** The pending insertion a deletion's text was cut from (by another author than the deletion's). */
export interface CutFrom { id: string; author: string; at: number }
export type TrackedChange =
  | { id: string; kind: 'insert'; range: TextRange; author: string; at: number }
  | { id: string; kind: 'delete'; position: number; text: string; author: string; at: number; insertion?: CutFrom };
/** What the adapter read just before applying an edit that removes text (see beforeEdit). */
export interface EditBefore {
  /** Each pending insertion the removed text cut into, with the part of `removed` it held (offsets into `removed`), in order. */
  cuts: readonly { id: string; from: number; to: number }[];
  /** Pending deletions whose position was the start of the removed text (forward delete extends these after). */
  atStart: readonly string[];
  /** Pending deletions whose position was the end of the removed text (backspace extends these before). */
  atEnd: readonly string[];
  /** Where pending deletions sat strictly inside the removed text: offsets into `removed`, ascending. Absent: none. */
  inside?: readonly number[];
}
/** One local edit of the text: `removed` was at [from, from + removed.length), `inserted` is now at [from, from + inserted.length). */
export interface TextEdit { from: number; removed: string; inserted: string; before?: EditBefore }
export type TrackOp =
  | { op: 'add-insert'; range: TextRange }
  | { op: 'extend-insert'; id: string; range: TextRange }                        // the insertion now covers `range`
  | { op: 'split-insert'; id: string; range: TextRange }                         // cut in two around `range`, the text just typed
  | { op: 'add-delete'; position: number; text: string; insertion?: CutFrom }
  | { op: 'extend-delete'; id: string; text: string; side: 'before' | 'after' }   // the new text goes before or after the kept text
  | { op: 'remove'; id: string };                                                // a suggestion that no longer covers anything

/** A name (an author) is cut to this many UTF-16 code units. */
export const MAX_NAME_LENGTH = 200;
/** A comment's text. */
export const MAX_COMMENT_LENGTH = 10_000;
/** A thread's quote of the text it was started on. */
export const MAX_QUOTE_LENGTH = 200;
/** A tracked deletion's kept text, per record. */
export const MAX_DELETED_TEXT_LENGTH = 100_000;

/** `text` cut to `max` UTF-16 code units, never inside a surrogate pair. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

type Insertion = Extract<TrackedChange, { kind: 'insert' }>;
type Deletion = Extract<TrackedChange, { kind: 'delete' }>;

const NOTHING_BEFORE: EditBefore = { cuts: [], atStart: [], atEnd: [] };

/**
 * What an edit removing [from, from + removedLength) needs to be recorded,
 * read from the suggestions as they are BEFORE the edit is applied.
 */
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

/**
 * What recording `edit`, made by `author`, does to the pending changes of one file. `changes` are given as they
 * are after the edit was applied to the text (anchored ranges have already moved). Pure; never throws.
 */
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
    // The pending insertion each removed character lay in, if any.
    const owner: (Insertion | undefined)[] = new Array<Insertion | undefined>(removed.length);
    for (const cut of before.cuts) {
      const ins = insertions.get(cut.id);
      if (!ins) continue;
      for (let i = Math.max(0, cut.from); i < Math.min(removed.length, cut.to); i++) owner[i] = ins;
    }
    // Rule 5: parts in order; own pending text needs no record and does not separate parts.
    // A pending deletion inside the removed text separates parts, so each deletion's characters stay one block.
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
    // Only the deletion right next to the removed text: the first at its end, the last at its start (`changes` are in text order).
    // A pending deletion inside the removed text, between the part and that deletion, keeps them apart.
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
    // Rule 3: an insertion this edit left empty goes.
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
    // Rule 1.
    const cover = live.find((c) => c.range.from <= p && q <= c.range.to);
    if (cover) {
      if (cover.author !== author) ops.push({ op: 'split-insert', id: cover.id, range }, { op: 'add-insert', range });
      return ops;
    }
    // Rule 2.
    // A pending deletion at the junction lies between the two (its text would come back inside the insertion).
    const deletionAt = (at: number) => [...deletions.values()].some((d) => d.position === at);
    const endOf = deletedHere || deletionAt(p) ? undefined : live.find((c) => c.author === author && c.range.to === p);
    const startOf = deletionAt(q) ? undefined : live.find((c) => c.author === author && c.range.from === q);
    if (endOf) ops.push({ op: 'extend-insert', id: endOf.id, range: { from: endOf.range.from, to: q } });
    else if (startOf) ops.push({ op: 'extend-insert', id: startOf.id, range: { from: p, to: startOf.range.to } });
    else ops.push({ op: 'add-insert', range });
  }
  return ops;
}
