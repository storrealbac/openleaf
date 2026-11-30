// A small reference model of a text with anchored review records, for the
// tests of trackEdit (review.test.ts, review.property.test.ts). Not shipped.
//
// The text is a sequence of characters, each with an id; a deleted character
// stays in the sequence as a tombstone, as in Yjs (the real adapter). Anchors
// name characters, so they move with the text the way Yjs relative positions
// do:
//   - an insertion's range runs from "before its first character" to "after
//     its last character"; a deletion's position is "before its first deleted
//     character" (a tombstone);
//   - text typed at offset p goes after every tombstone that follows the p-th
//     visible character (Yjs skips deleted items before inserting), so it lands
//     right before the next visible character;
//   - rejecting a deletion brings its very characters back (as a Yjs redo
//     does, which relative positions follow), so everything anchored to them
//     sees them again.
import { beforeEdit, trackEdit, type CutFrom, type TextEdit, type TrackOp, type TrackedChange } from './review';

interface El {
  id: number;
  ch: string;
  gone: boolean;
}

type Rec =
  | { kind: 'insert'; id: string; author: string; at: number; start: number; end: number }
  | { kind: 'delete'; id: string; author: string; at: number; els: number[]; text: string; insertion?: CutFrom };

export class ReviewModel {
  readonly seq: El[] = [];
  readonly recs = new Map<string, Rec>();
  /** The calls made on this model, as code that rebuilds it (for a failing case to paste into a test). */
  readonly log: string[];
  private nextEl = 0;
  private nextRec = 0;
  private clock = 0;

  constructor(readonly original: string) {
    for (const ch of original.split('')) this.seq.push({ id: this.nextEl++, ch, gone: false });
    this.log = [`const m = new ReviewModel(${JSON.stringify(original)});`];
  }

  text(): string {
    return this.seq.filter((e) => !e.gone).map((e) => e.ch).join('');
  }

  /** Every record as trackEdit sees it: offsets now, empty insertions included, in text order. */
  all(): TrackedChange[] {
    const out: { c: TrackedChange; order: number }[] = [];
    for (const r of this.recs.values()) {
      const c = this.resolve(r);
      out.push({ c, order: this.indexOf(r.kind === 'insert' ? r.start : (r.els[0] ?? -1)) });
    }
    return out.sort((a, b) => pos(a.c) - pos(b.c) || a.order - b.order).map((x) => x.c);
  }

  /** What a reviewer sees: non-empty insertions and every deletion. */
  pending(): TrackedChange[] {
    return this.all().filter((c) => c.kind === 'delete' || c.range.from < c.range.to);
  }

  /** A local edit by `author`, recorded with beforeEdit and trackEdit exactly as an adapter would. */
  edit(author: string, from: number, removedLength: number, inserted: string): TrackOp[] {
    this.log.push(`m.edit(${JSON.stringify(author)}, ${from}, ${removedLength}, ${JSON.stringify(inserted)});`);
    const text = this.text();
    const removed = text.slice(from, from + removedLength);
    const before = beforeEdit(this.all(), from, removedLength);
    const authorOf = new Map([...this.recs.values()].map((r) => [r.id, r.author]));
    const own = new Set<number>();
    for (const cut of before.cuts) if (authorOf.get(cut.id) === author) for (let i = cut.from; i < cut.to; i++) own.add(i);
    const visible = this.seq.filter((e) => !e.gone);
    const removedEls = visible.slice(from, from + removedLength);
    for (const e of removedEls) e.gone = true;
    this.insertAt(from, inserted);
    const edit: TextEdit = { from, removed, inserted, before };
    const ops = trackEdit(this.all(), edit, author);
    const stream = removedEls.filter((_, i) => !own.has(i)).map((e) => e.id);
    this.apply(ops, author, ++this.clock, stream);
    this.check();
    return ops;
  }

  reject(id: string): void {
    this.log.push(`m.reject(${JSON.stringify(id)});`);
    const r = this.recs.get(id);
    if (!r) throw new Error(`no record ${id}`);
    this.recs.delete(id);
    if (r.kind === 'insert') {
      const [a, b] = [this.indexOf(r.start), this.indexOf(r.end)];
      for (let i = a; i <= b; i++) {
        const e = this.seq[i];
        if (e) e.gone = true;
      }
      for (const d of this.recs.values()) if (d.kind === 'delete' && d.insertion?.id === id) this.recs.delete(d.id);
    } else {
      const els = new Set(r.els);
      for (const e of this.seq) if (els.has(e.id)) e.gone = false;
      if (r.insertion) this.restoreInsertion(r.els, r.insertion);
    }
    this.check();
  }

  accept(id: string): void {
    this.log.push(`m.accept(${JSON.stringify(id)});`);
    const r = this.recs.get(id);
    if (!r) throw new Error(`no record ${id}`);
    this.recs.delete(id);
    if (r.kind === 'insert') {
      for (const d of this.recs.values()) if (d.kind === 'delete' && d.insertion?.id === id) delete d.insertion;
    }
    this.check();
  }

  /** The case so far, as code. */
  script(): string {
    return this.log.join('\n');
  }

  // --- internals ---

  /**
   * Text cut from a pending insertion came back: each run of it, left to right,
   * is recorded as text typed by that insertion's author at its time, so it
   * joins the insertion that covers or touches it, or becomes one again.
   */
  private restoreInsertion(elIds: readonly number[], from: CutFrom): void {
    const ids = new Set(elIds);
    const covered = (o: number) => this.pending().some((c) => c.kind === 'insert' && c.range.from <= o && o < c.range.to);
    const offsets: number[] = [];
    let offset = 0;
    for (const e of this.seq) {
      if (e.gone) continue;
      if (ids.has(e.id) && !covered(offset)) offsets.push(offset);
      offset++;
    }
    const runs: { from: number; to: number }[] = [];
    for (const o of offsets) {
      const last = runs.at(-1);
      if (last && last.to === o) last.to = o + 1;
      else runs.push({ from: o, to: o + 1 });
    }
    const text = this.text();
    for (const run of runs) {
      const ops = trackEdit(this.all(), { from: run.from, removed: '', inserted: text.slice(run.from, run.to) }, from.author);
      this.apply(ops, from.author, from.at, []);
    }
  }

  private apply(ops: readonly TrackOp[], author: string, at: number, stream: number[]): void {
    for (const op of ops) {
      switch (op.op) {
        case 'add-insert': {
          const id = `i${++this.nextRec}`;
          this.recs.set(id, { kind: 'insert', id, author, at, start: this.visibleAt(op.range.from), end: this.visibleAt(op.range.to - 1) });
          break;
        }
        case 'extend-insert': {
          // Only the anchor on the side that grew moves: the other may sit on a
          // tombstone whose text a deletion cut from this insertion holds.
          const r = this.insertion(op.id);
          const now = this.resolve(r);
          if (now.kind !== 'insert') throw new Error('not an insertion');
          if (op.range.from < now.range.from) r.start = this.visibleAt(op.range.from);
          if (op.range.to > now.range.to) r.end = this.visibleAt(op.range.to - 1);
          break;
        }
        case 'split-insert': {
          const r = this.insertion(op.id);
          const now = this.resolve(r);
          if (now.kind !== 'insert') throw new Error('not an insertion');
          const head = op.range.from > now.range.from;
          const tail = now.range.to > op.range.to;
          if (!head && !tail) {
            this.recs.delete(r.id);
          } else if (!head) {
            r.start = this.visibleAt(op.range.to);
          } else if (!tail) {
            r.end = this.visibleAt(op.range.from - 1);
          } else {
            const id = `i${++this.nextRec}`;
            this.recs.set(id, { kind: 'insert', id, author: r.author, at: r.at, start: this.visibleAt(op.range.to), end: r.end });
            r.end = this.visibleAt(op.range.from - 1);
            for (const d of this.recs.values()) {
              if (d.kind !== 'delete' || d.insertion?.id !== r.id) continue;
              const p = this.resolve(d);
              if (p.kind === 'delete' && p.position >= op.range.to) d.insertion = { ...d.insertion, id };
            }
          }
          break;
        }
        case 'add-delete': {
          const id = `d${++this.nextRec}`;
          const els = this.take(stream, op.text);
          this.recs.set(id, { kind: 'delete', id, author, at, els, text: op.text, ...(op.insertion ? { insertion: { ...op.insertion } } : {}) });
          break;
        }
        case 'extend-delete': {
          const r = this.recs.get(op.id);
          if (r?.kind !== 'delete') throw new Error(`no deletion ${op.id}`);
          const els = this.take(stream, op.text);
          if (op.side === 'before') {
            r.els = [...els, ...r.els];
            r.text = op.text + r.text;
          } else {
            r.els = [...r.els, ...els];
            r.text += op.text;
          }
          break;
        }
        case 'remove':
          if (!this.recs.delete(op.id)) throw new Error(`remove: no record ${op.id}`);
          break;
      }
    }
    if (stream.length > 0) throw new Error(`deleted characters no op took: ${stream.length}`);
  }

  /** The next characters of `stream`, which must spell `text`. */
  private take(stream: number[], text: string): number[] {
    const els = stream.splice(0, text.length);
    const chars = els.map((id) => this.seq[this.indexOf(id)]?.ch ?? '?').join('');
    if (chars !== text) throw new Error(`op text ${JSON.stringify(text)} is not the deleted characters ${JSON.stringify(chars)}`);
    return els;
  }

  private insertion(id: string): Extract<Rec, { kind: 'insert' }> {
    const r = this.recs.get(id);
    if (r?.kind !== 'insert') throw new Error(`no insertion ${id}`);
    return r;
  }

  private insertAt(offset: number, text: string): void {
    if (text === '') return;
    let index = this.seq.length;
    let seen = 0;
    for (let i = 0; i < this.seq.length; i++) {
      if (this.seq[i]?.gone) continue;
      if (seen === offset) {
        index = i;
        break;
      }
      seen++;
    }
    this.seq.splice(index, 0, ...text.split('').map((ch) => ({ id: this.nextEl++, ch, gone: false })));
  }

  private indexOf(elId: number): number {
    return this.seq.findIndex((e) => e.id === elId);
  }

  private visibleBefore(index: number): number {
    let n = 0;
    for (let i = 0; i < index; i++) if (!this.seq[i]?.gone) n++;
    return n;
  }

  private visibleAt(offset: number): number {
    let seen = 0;
    for (const e of this.seq) {
      if (e.gone) continue;
      if (seen === offset) return e.id;
      seen++;
    }
    throw new Error(`no visible character at ${offset}`);
  }

  private resolve(r: Rec): TrackedChange {
    if (r.kind === 'insert') {
      const a = this.indexOf(r.start);
      const b = this.indexOf(r.end);
      const from = this.visibleBefore(a);
      const to = this.visibleBefore(b) + (this.seq[b]?.gone ? 0 : 1);
      return { id: r.id, kind: 'insert', range: { from, to: Math.max(from, to) }, author: r.author, at: r.at };
    }
    const position = this.visibleBefore(this.indexOf(r.els[0] ?? -1));
    return { id: r.id, kind: 'delete', position, text: r.text, author: r.author, at: r.at, ...(r.insertion ? { insertion: { ...r.insertion } } : {}) };
  }

  /** Pending insertions never overlap; a deletion's characters are all tombstones that spell its text. */
  private check(): void {
    const ins = this.pending().filter((c) => c.kind === 'insert');
    for (let i = 1; i < ins.length; i++) {
      const [a, b] = [ins[i - 1], ins[i]];
      if (a?.kind === 'insert' && b?.kind === 'insert' && b.range.from < a.range.to) {
        throw new Error(`insertions overlap: ${a.id} ${JSON.stringify(a.range)} and ${b.id} ${JSON.stringify(b.range)}`);
      }
    }
    const owner = new Map<number, Extract<Rec, { kind: 'delete' }>>();
    for (const r of this.recs.values()) {
      if (r.kind !== 'delete') continue;
      const els = r.els.map((id) => this.seq[this.indexOf(id)]);
      if (els.some((e) => !e?.gone)) throw new Error(`deletion ${r.id} holds a visible character`);
      if (els.map((e) => e?.ch).join('') !== r.text) throw new Error(`deletion ${r.id} text does not match its characters`);
      for (const id of r.els) owner.set(id, r);
    }
    // A pending deletion's characters are one block: no visible character and no other pending deletion's character between them.
    for (const r of this.recs.values()) {
      if (r.kind !== 'delete' || r.els.length === 0) continue;
      const idx = r.els.map((id) => this.indexOf(id));
      for (let i = Math.min(...idx); i <= Math.max(...idx); i++) {
        const e = this.seq[i];
        if (!e) continue;
        const o = owner.get(e.id);
        if (!e.gone || (o && o !== r)) throw new Error(`deletion ${r.id} is not one block: ${e.gone ? `${o?.id ?? ''}'s` : 'a visible'} character lies inside it`);
      }
    }
    // A pending insertion holds no pending deletion's character, except one cut from it.
    for (const r of this.recs.values()) {
      if (r.kind !== 'insert') continue;
      const [a, b] = [this.indexOf(r.start), this.indexOf(r.end)];
      for (let i = a; i <= b; i++) {
        const o = owner.get(this.seq[i]?.id ?? -1);
        if (o && o.insertion?.id !== r.id) throw new Error(`insertion ${r.id} holds a character of deletion ${o.id}`);
      }
    }
  }
}

const pos = (c: TrackedChange): number => (c.kind === 'insert' ? c.range.from : c.position);
