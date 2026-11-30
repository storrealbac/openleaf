import * as Y from 'yjs';
import type { ChatDocument, ChatDocumentFactory } from '@core/application';
import { MAX_CHAT_ID_LENGTH, MAX_CHAT_MESSAGES, chatView, parseChatMessage, type ChatMessage } from '@core/domain';

/*
 * ChatDocument on Yjs (M4i): a Y.Doc of its own, never the project's.
 *
 * Layout: getArray('chat'), a list of plain values, each one entry:
 *   a message version   { id, author: { id, name }, at, text, editedAt }   (a post, or an edit)
 *   a removal           { removed: id }
 * Anything else in the array (written by another device) is an entry nobody
 * can read: it is not shown, and authorsOf names it as nobody.
 *
 * What is shown is the domain's chatView(every version held, every id
 * removed). Yjs makes two copies that hold the same updates hold the same
 * array, whatever the order the updates came in or how often; chatView then
 * makes the same list from the same entries, whatever their order. An edit
 * pushes a new version of the id and deletes the versions this copy held of
 * it; a removal deletes them all and pushes the removal, which hides any
 * version that arrives later. Every value read from the array, an update or a
 * file goes through parseChatMessage, and is never trusted to have its type.
 *
 * Origins tell the changes apart: LOCAL for post, edit and remove (onChange
 * 'local', and the transaction's own update goes out through onUpdate);
 * REMOTE for applyUpdate and MERGE for merge (onChange 'remote', never
 * onUpdate: the room checks that every version in a sender's update names
 * the sender, and a merge carries other people's messages); LOAD for decode,
 * before anyone listens. What merge and decode add is under this copy's own
 * Yjs client, and reaches a peer only through encodeUpdateSince (an answer,
 * whose authors the room does not check).
 *
 * The saved form (encode) is CHAT_FILE_MARKER, then the format byte, then the Yjs
 * update of a fresh document holding the shown messages (at most
 * MAX_CHAT_MESSAGES and MAX_CHAT_BYTES, by chatView) and the removed ids (the
 * last MAX_CHAT_MESSAGES of them): no deleted entry, no older version, no
 * tombstone. A fresh document has a fresh Yjs client, so a copy decoded from
 * a file and a live copy that never saw it share no Yjs history; merge adds a
 * version only when this copy holds no equal one, and chatView shows one
 * message per id. decode reads the file's entries and stamps them again under
 * the new copy's client, as the in-memory fake does.
 */

const ROOT = 'chat';

/** Starts every saved chat: a zero byte, then "chat-yjs", then a zero byte; the format byte follows. */
export const CHAT_FILE_MARKER = Uint8Array.of(0x00, 0x63, 0x68, 0x61, 0x74, 0x2d, 0x79, 0x6a, 0x73, 0x00);
/** The format byte this version writes and reads. */
export const CHAT_FILE_FORMAT = 1;

/** Who authorsOf names for an entry it cannot read: no account's email (it holds a NUL), so the room refuses the update. */
export const UNREADABLE_AUTHOR = '\u0000unreadable';

/** Origin of post, edit and remove. */
export const CHAT_LOCAL_ORIGIN = Symbol('collab-yjs chat local');
/** Origin of applyUpdate (a peer's change). */
export const CHAT_REMOTE_ORIGIN = Symbol('collab-yjs chat remote');
/** Origin of merge (another saved chat). */
export const CHAT_MERGE_ORIGIN = Symbol('collab-yjs chat merge');
/** Origin of decode (a saved chat read into a fresh copy). */
const CHAT_LOAD_ORIGIN = Symbol('collab-yjs chat load');

type Entry = { kind: 'version'; m: ChatMessage } | { kind: 'removal'; id: string } | { kind: 'unreadable' };

const UNREADABLE: Entry = { kind: 'unreadable' };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What one value of the array is. Objects are read once: Yjs hands out the
 * same object for an entry every time (its content array), so the reading is
 * kept against it.
 */
const readings = new WeakMap<object, Entry>();

function classify(value: unknown): Entry {
  if (typeof value !== 'object' || value === null) return UNREADABLE;
  const known = readings.get(value);
  if (known) return known;
  let entry: Entry = UNREADABLE;
  if (isRecord(value)) {
    if ('removed' in value) {
      const id = value['removed'];
      if (typeof id === 'string' && id.length > 0 && id.length <= MAX_CHAT_ID_LENGTH) entry = { kind: 'removal', id };
    } else {
      const m = parseChatMessage(value);
      if (m) entry = { kind: 'version', m };
    }
  }
  readings.set(value, entry);
  return entry;
}

/** The value stored for a version: a plain object of its own (Yjs keeps the object it is given). */
function versionValue(m: ChatMessage): Record<string, unknown> {
  const value = { id: m.id, author: { id: m.author.id, name: m.author.name }, at: m.at, text: m.text, editedAt: m.editedAt };
  readings.set(value, { kind: 'version', m });
  return value;
}

function removalValue(id: string): Record<string, unknown> {
  const value = { removed: id };
  readings.set(value, { kind: 'removal', id });
  return value;
}

const sameVersion = (a: ChatMessage, b: ChatMessage): boolean =>
  a.id === b.id && a.at === b.at && a.text === b.text && a.editedAt === b.editedAt && a.author.id === b.author.id && a.author.name === b.author.name;

/** What a copy holds, read from its array. */
interface Index {
  /** Every version, in the array's order. */
  versions: ChatMessage[];
  byId: Map<string, ChatMessage[]>;
  removed: Set<string>;
  /** The removed ids in the array's order, once each (encode keeps the last MAX_CHAT_MESSAGES). */
  removals: string[];
}

function emptyIndex(): Index {
  return { versions: [], byId: new Map(), removed: new Set(), removals: [] };
}

function addVersion(index: Index, m: ChatMessage): void {
  index.versions.push(m);
  const held = index.byId.get(m.id);
  if (held) held.push(m);
  else index.byId.set(m.id, [m]);
}

function addRemoval(index: Index, id: string): void {
  if (index.removed.has(id)) return;
  index.removed.add(id);
  index.removals.push(id);
}

function indexOf(values: readonly unknown[]): Index {
  const index = emptyIndex();
  for (const value of values) {
    const e = classify(value);
    if (e.kind === 'version') addVersion(index, e.m);
    else if (e.kind === 'removal') addRemoval(index, e.id);
  }
  return index;
}

/** A saved chat as read from a file: its messages (each parsed) and its removed ids; null for bytes in no format this reads. */
function readSaved(bytes: Uint8Array): { messages: ChatMessage[]; removed: string[] } | null {
  if (bytes.length < CHAT_FILE_MARKER.length + 1) return null;
  for (let i = 0; i < CHAT_FILE_MARKER.length; i++) if (bytes[i] !== CHAT_FILE_MARKER[i]) return null;
  if (bytes[CHAT_FILE_MARKER.length] !== CHAT_FILE_FORMAT) return null;
  const update = bytes.subarray(CHAT_FILE_MARKER.length + 1);
  const doc = new Y.Doc();
  try {
    // Decoded whole first: Y.applyUpdate can apply part of a malformed update before it throws.
    Y.decodeUpdate(update);
    Y.applyUpdate(doc, update);
    const index = indexOf(doc.getArray<unknown>(ROOT).toArray());
    return { messages: index.versions, removed: index.removals };
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

function withMarker(update: Uint8Array): Uint8Array {
  const out = new Uint8Array(CHAT_FILE_MARKER.length + 1 + update.length);
  out.set(CHAT_FILE_MARKER, 0);
  out[CHAT_FILE_MARKER.length] = CHAT_FILE_FORMAT;
  out.set(update, CHAT_FILE_MARKER.length + 1);
  return out;
}

export class YjsChatDocument implements ChatDocument {
  readonly ydoc = new Y.Doc();
  private readonly array: Y.Array<unknown> = this.ydoc.getArray<unknown>(ROOT);
  /** What the array holds, read again lazily after a change this copy did not index itself. */
  private index: Index | null = emptyIndex();
  /** Set while post's transaction runs: post indexed its version already. */
  private indexed = false;
  private view: readonly ChatMessage[] | null = null;
  private readonly changeListeners = new Set<(origin: 'local' | 'remote') => void>();
  private readonly updateListeners = new Set<(update: Uint8Array) => void>();
  private destroyed = false;

  constructor() {
    this.array.observe(this.onArray);
    this.ydoc.on('update', this.onYUpdate);
  }

  messages(): readonly ChatMessage[] {
    this.view ??= chatView(this.held().versions, this.held().removed);
    return this.view;
  }

  post(message: ChatMessage): void {
    if (this.destroyed) return;
    // A message that is not one (as a receiver would read it) is not written: every copy would drop it.
    const m = parseChatMessage(message);
    if (!m) return;
    const index = this.held();
    if (index.removed.has(m.id) || index.byId.has(m.id)) return;
    addVersion(index, m);
    this.indexed = true;
    try {
      this.ydoc.transact(() => this.array.push([versionValue(m)]), CHAT_LOCAL_ORIGIN);
    } finally {
      this.indexed = false;
    }
  }

  edit(id: string, text: string, at: number): void {
    if (this.destroyed) return;
    const shown = this.messages().find((m) => m.id === id);
    if (!shown) return;
    const m = parseChatMessage({ ...shown, author: { ...shown.author }, text, editedAt: at });
    if (!m) return;
    this.ydoc.transact(() => {
      this.deleteVersionsOf(id);
      this.array.push([versionValue(m)]);
    }, CHAT_LOCAL_ORIGIN);
  }

  remove(id: string): void {
    if (this.destroyed || typeof id !== 'string' || id.length === 0 || id.length > MAX_CHAT_ID_LENGTH) return;
    if (this.held().removed.has(id)) return;
    this.ydoc.transact(() => {
      this.deleteVersionsOf(id);
      this.array.push([removalValue(id)]);
    }, CHAT_LOCAL_ORIGIN);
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
    const messages = this.messages();
    const { removals } = this.held();
    const kept = removals.length > MAX_CHAT_MESSAGES ? removals.slice(removals.length - MAX_CHAT_MESSAGES) : removals;
    const fresh = new Y.Doc();
    try {
      const values: unknown[] = [];
      for (const m of messages) values.push(versionValue(m));
      for (const id of kept) values.push(removalValue(id));
      if (values.length > 0) fresh.getArray<unknown>(ROOT).push(values);
      return withMarker(Y.encodeStateAsUpdate(fresh));
    } finally {
      fresh.destroy();
    }
  }

  /**
   * Decodes the whole update before applying it (Y.applyUpdate can apply part
   * of a malformed update before it throws), as YjsProjectDocument does.
   * Structs whose base this copy lacks are held by Yjs until it arrives.
   */
  applyUpdate(update: Uint8Array): void {
    try {
      Y.decodeUpdate(update);
    } catch (cause) {
      throw new Error('not a chat update', { cause });
    }
    if (this.destroyed) return;
    Y.applyUpdate(this.ydoc, update, CHAT_REMOTE_ORIGIN);
  }

  encodeStateVector(): Uint8Array {
    return Y.encodeStateVector(this.ydoc);
  }

  encodeUpdateSince(vector: Uint8Array): Uint8Array {
    try {
      Y.decodeStateVector(vector);
    } catch (cause) {
      throw new Error('not a chat state vector', { cause });
    }
    return Y.encodeStateAsUpdate(this.ydoc, vector);
  }

  merge(other: Uint8Array): void {
    if (this.destroyed) return;
    const saved = readSaved(other);
    if (!saved) return;
    const index = this.held();
    const theirsRemoved = new Set(saved.removed);
    const values: unknown[] = [];
    const removing = new Set<string>();
    for (const id of saved.removed) {
      if (index.removed.has(id) || removing.has(id)) continue;
      removing.add(id);
      values.push(removalValue(id));
    }
    const adding: ChatMessage[] = [];
    for (const m of saved.messages) {
      if (index.removed.has(m.id) || theirsRemoved.has(m.id)) continue;
      if (index.byId.get(m.id)?.some((v) => sameVersion(v, m)) || adding.some((v) => sameVersion(v, m))) continue;
      adding.push(m);
      values.push(versionValue(m));
    }
    if (values.length === 0) return;
    this.ydoc.transact(() => this.array.push(values), CHAT_MERGE_ORIGIN);
  }

  /**
   * Reads the update without applying it. A version names its author; a
   * removal, a deleted entry and a delete set name none; any other content
   * (an entry that is no message, a nested type, a map entry, text, a root
   * other than the chat) names UNREADABLE_AUTHOR, so the room refuses it.
   */
  authorsOf(update: Uint8Array): readonly string[] | null {
    let decoded: ReturnType<typeof Y.decodeUpdate>;
    try {
      decoded = Y.decodeUpdate(update);
    } catch {
      return null;
    }
    const authors: string[] = [];
    for (const struct of decoded.structs) {
      if (!(struct instanceof Y.Item)) continue;
      const content: unknown = struct.content;
      if (content instanceof Y.ContentDeleted) continue;
      // Decoded, not integrated: a root's parent is its name, an entry placed by its neighbours has none.
      const parent: unknown = struct.parent;
      const inChat = parent === null || parent === ROOT;
      if (!inChat || struct.parentSub !== null || !(content instanceof Y.ContentAny || content instanceof Y.ContentJSON)) {
        authors.push(UNREADABLE_AUTHOR);
        continue;
      }
      for (const value of content.getContent() as unknown[]) {
        const e = classify(value);
        if (e.kind === 'version') authors.push(e.m.author.id);
        else if (e.kind === 'unreadable') authors.push(UNREADABLE_AUTHOR);
      }
    }
    return authors;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.changeListeners.clear();
    this.updateListeners.clear();
    this.array.unobserve(this.onArray);
    this.ydoc.off('update', this.onYUpdate);
    this.ydoc.destroy();
    this.index = emptyIndex();
    this.view = [];
  }

  /** Writes a saved chat into this fresh copy (decode), under its own client; nobody listens yet. */
  load(saved: { messages: readonly ChatMessage[]; removed: readonly string[] }): void {
    const removed = new Set(saved.removed);
    const values: unknown[] = [];
    for (const id of removed) values.push(removalValue(id));
    for (const m of saved.messages) if (!removed.has(m.id)) values.push(versionValue(m));
    if (values.length > 0) this.ydoc.transact(() => this.array.push(values), CHAT_LOAD_ORIGIN);
  }

  // --- inside ---

  private held(): Index {
    this.index ??= indexOf(this.array.toArray());
    return this.index;
  }

  /** Deletes every version of `id` this copy holds (inside a transaction). */
  private deleteVersionsOf(id: string): void {
    const values = this.array.toArray();
    for (let i = values.length - 1; i >= 0; i--) {
      const e = classify(values[i]);
      if (e.kind === 'version' && e.m.id === id) this.array.delete(i, 1);
    }
  }

  private readonly onArray = (_event: Y.YArrayEvent<unknown>, transaction: Y.Transaction): void => {
    if (this.destroyed) return;
    if (!this.indexed) this.index = null;
    this.view = null;
    const origin = transaction.origin === CHAT_LOCAL_ORIGIN ? 'local' : 'remote';
    for (const listener of [...this.changeListeners]) listener(origin);
  };

  private readonly onYUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.destroyed || origin !== CHAT_LOCAL_ORIGIN) return;
    for (const listener of [...this.updateListeners]) listener(update.slice());
  };
}

/** ChatDocumentFactory on Yjs. */
export class YjsChatDocuments implements ChatDocumentFactory {
  create(): YjsChatDocument {
    return new YjsChatDocument();
  }

  decode(bytes: Uint8Array): YjsChatDocument {
    const doc = new YjsChatDocument();
    const saved = readSaved(bytes);
    if (saved) doc.load(saved);
    return doc;
  }

  canRead(bytes: Uint8Array): boolean {
    return readSaved(bytes) !== null;
  }
}
