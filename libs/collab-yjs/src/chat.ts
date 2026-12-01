import * as Y from 'yjs';
import type { ChatDocument, ChatDocumentFactory } from '@core/application';
import { MAX_CHAT_ID_LENGTH, MAX_CHAT_MESSAGES, chatView, parseChatMessage, type ChatMessage } from '@core/domain';

const ROOT = 'chat';

export const CHAT_FILE_MARKER = Uint8Array.of(0x00, 0x63, 0x68, 0x61, 0x74, 0x2d, 0x79, 0x6a, 0x73, 0x00);
export const CHAT_FILE_FORMAT = 1;

export const UNREADABLE_AUTHOR = '\u0000unreadable';

export const CHAT_LOCAL_ORIGIN = Symbol('collab-yjs chat local');
export const CHAT_REMOTE_ORIGIN = Symbol('collab-yjs chat remote');
export const CHAT_MERGE_ORIGIN = Symbol('collab-yjs chat merge');
const CHAT_LOAD_ORIGIN = Symbol('collab-yjs chat load');

type Entry = { kind: 'version'; m: ChatMessage } | { kind: 'removal'; id: string } | { kind: 'unreadable' };

const UNREADABLE: Entry = { kind: 'unreadable' };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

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

interface Index {
  versions: ChatMessage[];
  byId: Map<string, ChatMessage[]>;
  removed: Set<string>;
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

function readSaved(bytes: Uint8Array): { messages: ChatMessage[]; removed: string[] } | null {
  if (bytes.length < CHAT_FILE_MARKER.length + 1) return null;
  for (let i = 0; i < CHAT_FILE_MARKER.length; i++) if (bytes[i] !== CHAT_FILE_MARKER[i]) return null;
  if (bytes[CHAT_FILE_MARKER.length] !== CHAT_FILE_FORMAT) return null;
  const update = bytes.subarray(CHAT_FILE_MARKER.length + 1);
  const doc = new Y.Doc();
  try {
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
  private index: Index | null = emptyIndex();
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

  load(saved: { messages: readonly ChatMessage[]; removed: readonly string[] }): void {
    const removed = new Set(saved.removed);
    const values: unknown[] = [];
    for (const id of removed) values.push(removalValue(id));
    for (const m of saved.messages) if (!removed.has(m.id)) values.push(versionValue(m));
    if (values.length > 0) this.ydoc.transact(() => this.array.push(values), CHAT_LOAD_ORIGIN);
  }

  private held(): Index {
    this.index ??= indexOf(this.array.toArray());
    return this.index;
  }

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
