import { MAX_CHAT_MESSAGES, chatView, parseChatMessage, type ChatMessage } from '@core/domain';
import type { ChatDocument, ChatDocumentFactory } from '../ports/chat-document';

/*
 * ChatDocument in memory, shaped like the Yjs one it stands for.
 *
 * A copy is a set of entries, each stamped (client, clock) by the copy that
 * made it: a message version, or a removed id. Every copy has a client id of
 * its own and counts its clocks from 1. An update is a list of entries; the
 * state vector gives, per client, the highest clock held with no gap below
 * it, so an entry that arrived after a gap is asked for again until the gap
 * is filled (as Yjs keeps such structs pending).
 *
 * encode() writes what is shown and the removed ids, nothing else; decode
 * stamps them again under a fresh client id (as a fresh Yjs document would),
 * so two copies decoded from one file hold the same messages twice, which
 * chatView shows once. merge() adds only versions and removals not held yet.
 */

const UPDATE = 'openleaf-memory-chat-update';
const VECTOR = 'openleaf-memory-chat-vector';
const SAVED = 'openleaf-memory-chat';

interface Entry { c: string; k: number; m: ChatMessage | null; r: string | null }

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

let copies = 0;
function newClient(): string {
  copies++;
  return `${copies.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

function readEntries(bytes: Uint8Array): Entry[] | null {
  const v = json(bytes);
  if (!isRecord(v) || v['kind'] !== UPDATE || !Array.isArray(v['entries'])) return null;
  const out: Entry[] = [];
  for (const e of v['entries'] as unknown[]) {
    if (!isRecord(e) || typeof e['c'] !== 'string' || typeof e['k'] !== 'number' || !Number.isSafeInteger(e['k']) || e['k'] < 1) return null;
    const r = typeof e['r'] === 'string' ? e['r'] : null;
    // A version that is not a message is kept as an empty slot: the clock still counts.
    const m = r === null ? parseChatMessage(e['m']) : null;
    out.push({ c: e['c'], k: e['k'], m, r });
  }
  return out;
}

function readSaved(bytes: Uint8Array): { messages: ChatMessage[]; removed: string[] } | null {
  const v = json(bytes);
  if (!isRecord(v) || v['kind'] !== SAVED || v['format'] !== 1 || !Array.isArray(v['messages']) || !Array.isArray(v['removed'])) return null;
  const messages: ChatMessage[] = [];
  for (const m of v['messages'] as unknown[]) {
    const parsed = parseChatMessage(m);
    if (parsed) messages.push(parsed);
  }
  const removed = (v['removed'] as unknown[]).filter((r): r is string => typeof r === 'string');
  return { messages, removed };
}

const sameVersion = (a: ChatMessage, b: ChatMessage): boolean =>
  a.id === b.id && a.at === b.at && a.text === b.text && a.editedAt === b.editedAt && a.author.id === b.author.id && a.author.name === b.author.name;

const copyOf = (m: ChatMessage): ChatMessage => ({ id: m.id, author: { id: m.author.id, name: m.author.name }, at: m.at, text: m.text, editedAt: m.editedAt });

export class MemoryChatDocument implements ChatDocument {
  private readonly client = newClient();
  private clock = 0;
  private readonly entries = new Map<string, Entry>();
  /** Per client, the clocks held. */
  private readonly clocks = new Map<string, Set<number>>();
  private readonly removed = new Set<string>();
  /** Removal entries in the order they were added, for encode's cap. */
  private readonly removals: string[] = [];
  private view: readonly ChatMessage[] | null = null;
  private readonly changeListeners = new Set<(origin: 'local' | 'remote') => void>();
  private readonly updateListeners = new Set<(update: Uint8Array) => void>();
  private destroyed = false;

  /** A copy holding these messages and removed ids, stamped as its own. */
  static of(messages: readonly ChatMessage[], removed: readonly string[]): MemoryChatDocument {
    const doc = new MemoryChatDocument();
    for (const r of removed) doc.add(doc.stamp(null, r));
    for (const m of messages) if (!doc.removed.has(m.id)) doc.add(doc.stamp(copyOf(m), null));
    return doc;
  }

  messages(): readonly ChatMessage[] {
    this.view ??= chatView(this.versions(), this.removed);
    return this.view;
  }

  post(message: ChatMessage): void {
    if (this.destroyed || this.removed.has(message.id) || this.versions().some((v) => v.id === message.id)) return;
    this.local([this.stamp(copyOf(message), null)]);
  }

  edit(id: string, text: string, at: number): void {
    if (this.destroyed) return;
    const shown = this.messages().find((m) => m.id === id);
    if (!shown) return;
    this.local([this.stamp({ ...copyOf(shown), text, editedAt: at }, null)]);
  }

  remove(id: string): void {
    if (this.destroyed || this.removed.has(id)) return;
    this.local([this.stamp(null, id)]);
  }

  onChange(listener: (origin: 'local' | 'remote') => void): () => void {
    if (!this.destroyed) this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  onUpdate(listener: (update: Uint8Array) => void): () => void {
    if (!this.destroyed) this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  encode(): Uint8Array {
    const removed = this.removals.length > MAX_CHAT_MESSAGES ? this.removals.slice(this.removals.length - MAX_CHAT_MESSAGES) : this.removals;
    return encoder.encode(JSON.stringify({ kind: SAVED, format: 1, messages: this.messages(), removed }));
  }

  applyUpdate(update: Uint8Array): void {
    const entries = readEntries(update);
    if (!entries) throw new Error('not a chat update');
    if (this.destroyed) return;
    let added = false;
    for (const e of entries) added = this.add(e) || added;
    if (added) this.changed('remote');
  }

  encodeStateVector(): Uint8Array {
    const clocks: [string, number][] = [];
    for (const [c, held] of this.clocks) {
      let k = 0;
      while (held.has(k + 1)) k++;
      if (k > 0) clocks.push([c, k]);
    }
    clocks.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return encoder.encode(JSON.stringify({ kind: VECTOR, clocks }));
  }

  encodeUpdateSince(vector: Uint8Array): Uint8Array {
    const v = json(vector);
    if (!isRecord(v) || v['kind'] !== VECTOR || !Array.isArray(v['clocks'])) throw new Error('not a chat state vector');
    const known = new Map<string, number>();
    for (const pair of v['clocks'] as unknown[]) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'number') known.set(pair[0], pair[1]);
    }
    return this.updateOf([...this.entries.values()].filter((e) => e.k > (known.get(e.c) ?? 0)));
  }

  merge(other: Uint8Array): void {
    if (this.destroyed) return;
    const saved = readSaved(other);
    if (!saved) return;
    const versions = this.versions();
    const fresh: Entry[] = [];
    for (const r of saved.removed) if (!this.removed.has(r) && !fresh.some((e) => e.r === r)) fresh.push(this.stamp(null, r));
    for (const m of saved.messages) {
      if (this.removed.has(m.id) || saved.removed.includes(m.id) || versions.some((v) => sameVersion(v, m))) continue;
      fresh.push(this.stamp(copyOf(m), null));
    }
    for (const e of fresh) this.add(e);
    if (fresh.length > 0) this.changed('remote');
  }

  authorsOf(update: Uint8Array): readonly string[] | null {
    const entries = readEntries(update);
    if (!entries) return null;
    return entries.flatMap((e) => (e.m ? [e.m.author.id] : []));
  }

  destroy(): void {
    this.destroyed = true;
    this.changeListeners.clear();
    this.updateListeners.clear();
    this.entries.clear();
    this.clocks.clear();
    this.removed.clear();
    this.removals.length = 0;
    this.view = [];
  }

  // --- inside ---

  private versions(): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const e of this.entries.values()) if (e.m) out.push(e.m);
    return out;
  }

  private stamp(m: ChatMessage | null, r: string | null): Entry {
    return { c: this.client, k: ++this.clock, m, r };
  }

  /** Adds an entry not held yet; a removal empties every version of its id. True when it was new. */
  private add(e: Entry): boolean {
    const key = `${e.c}\u0000${e.k}`;
    if (this.entries.has(key)) return false;
    let held = this.clocks.get(e.c);
    if (!held) {
      held = new Set();
      this.clocks.set(e.c, held);
    }
    held.add(e.k);
    if (e.r !== null) {
      if (!this.removed.has(e.r)) {
        this.removed.add(e.r);
        this.removals.push(e.r);
      }
      for (const other of this.entries.values()) if (other.m?.id === e.r) other.m = null;
      this.entries.set(key, { c: e.c, k: e.k, m: null, r: e.r });
    } else {
      this.entries.set(key, { c: e.c, k: e.k, m: e.m && !this.removed.has(e.m.id) ? copyOf(e.m) : null, r: null });
    }
    return true;
  }

  private local(entries: readonly Entry[]): void {
    for (const e of entries) this.add(e);
    this.changed('local');
    const update = this.updateOf(entries);
    for (const listener of [...this.updateListeners]) listener(update.slice());
  }

  private updateOf(entries: readonly Entry[]): Uint8Array {
    return encoder.encode(JSON.stringify({ kind: UPDATE, entries: entries.map((e) => ({ c: e.c, k: e.k, m: e.m, r: e.r })) }));
  }

  private changed(origin: 'local' | 'remote'): void {
    this.view = null;
    for (const listener of [...this.changeListeners]) listener(origin);
  }
}

/** ChatDocumentFactory in memory. */
export class MemoryChatDocumentFactory implements ChatDocumentFactory {
  create(): ChatDocument {
    return new MemoryChatDocument();
  }

  decode(bytes: Uint8Array): ChatDocument {
    const saved = readSaved(bytes);
    return saved ? MemoryChatDocument.of(saved.messages, saved.removed) : new MemoryChatDocument();
  }

  canRead(bytes: Uint8Array): boolean {
    return readSaved(bytes) !== null;
  }
}
