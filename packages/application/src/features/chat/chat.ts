import {
  CHAT_FUTURE_MS,
  MAX_NAME_LENGTH,
  chatOrder,
  chatProblem,
  cutText,
  fingerprint,
  unread,
  withinRate,
  type ChatMessage,
} from '@core/domain';
import type { ProjectChat } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { ChatDocument, ChatDocumentFactory } from './chat-document-port';
import { NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR } from '../../shared/errors';

export class ChatError extends Error {
  constructor(
    readonly reason: 'empty' | 'too-long' | 'too-fast' | 'unreadable' | 'no-author',
    message: string,
  ) {
    super(message);
  }
}

export type ReadMark = { id: string; at: number };

const encoder = new TextEncoder();

export class ChatPart {
  readonly doc: ChatDocument;
  private foreignBytes: Uint8Array | null = null;
  private touched: boolean;
  private readonly off: () => void;

  constructor(
    private readonly factory: ChatDocumentFactory,
    bytes: Uint8Array | null | undefined,
  ) {
    if (bytes && !factory.canRead(bytes)) {
      this.foreignBytes = bytes.slice();
      this.doc = factory.create();
    } else {
      this.doc = bytes ? factory.decode(bytes) : factory.create();
    }
    this.touched = Boolean(bytes);
    this.off = this.doc.onChange(() => {
      this.touched = true;
    });
  }

  foreign(): boolean {
    return this.foreignBytes !== null;
  }

  bytes(): Uint8Array | null {
    if (this.foreignBytes) return this.foreignBytes.slice();
    return this.touched || this.doc.messages().length > 0 ? this.doc.encode() : null;
  }

  fingerprint(): string | null {
    if (this.foreignBytes) return `foreign:${fingerprint(this.foreignBytes)}`;
    return messagesFingerprint(this.doc.messages());
  }

  mergeSaved(bytes: Uint8Array | null): void {
    if (!bytes) return;
    if (this.factory.canRead(bytes)) {
      if (!this.foreignBytes) this.doc.merge(bytes);
      return;
    }
    this.foreignBytes = bytes.slice();
  }

  destroy(): void {
    this.off();
    this.doc.destroy();
  }
}

function messagesFingerprint(messages: readonly ChatMessage[]): string | null {
  if (messages.length === 0) return null;
  const rows = messages.map((m) => [m.id, m.author.id, m.author.name, m.at, m.text, m.editedAt]);
  return fingerprint(encoder.encode(JSON.stringify(rows)));
}

export function chatFingerprint(factory: ChatDocumentFactory, bytes: Uint8Array | null | undefined): string | null {
  if (!bytes) return null;
  if (!factory.canRead(bytes)) return `foreign:${fingerprint(bytes)}`;
  const doc = factory.decode(bytes);
  try {
    return messagesFingerprint(doc.messages());
  } finally {
    doc.destroy();
  }
}

export function mergeChatBytes(factory: ChatDocumentFactory, a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): Uint8Array | null {
  if (!a) return b ? b.slice() : null;
  if (!b) return a.slice();
  const part = new ChatPart(factory, a);
  try {
    part.mergeSaved(b);
    return part.bytes();
  } finally {
    part.destroy();
  }
}

export interface ChatHost {
  readonly part: ChatPart;
  role(): ProjectRole;
  account(): { email: string; name: string | null } | null;
  shared(): boolean;
  listedEmail(): string | null;
  now(): number;
  newId(): string;
  readMark(): Promise<ReadMark | null>;
  setReadMark(mark: ReadMark): Promise<void>;
  assertOpen(): void;
}

export class SessionChat implements ProjectChat {
  private readonly listeners = new Set<() => void>();
  private readonly off: () => void;
  private closed = false;
  private mark: ReadMark | null = null;
  private markLoaded = false;
  private readonly known: Set<string>;
  private early: { id: string; at: number }[] = [];
  private readonly late = new Set<string>();
  private shown: readonly ChatMessage[] = [];
  private source: readonly ChatMessage[] | null = null;
  private revealAt = Infinity;

  constructor(private readonly host: ChatHost) {
    this.known = new Set(host.part.doc.messages().map((m) => m.id));
    this.off = host.part.doc.onChange(() => {
      this.noteArrivals();
      this.notify();
    });
    host.readMark().then(
      (mark) => this.loaded(mark),
      () => this.loaded(null),
    );
  }

  messages(): readonly ChatMessage[] {
    const all = this.host.part.doc.messages();
    const now = this.host.now();
    if (all === this.source && now < this.revealAt) return this.shown;
    this.source = all;
    this.revealAt = Infinity;
    const limit = now + CHAT_FUTURE_MS;
    if (all.every((m) => m.at <= limit)) {
      this.shown = all;
      return all;
    }
    const shown: ChatMessage[] = [];
    for (const m of all) {
      if (m.at <= limit) shown.push(m);
      else this.revealAt = Math.min(this.revealAt, m.at - CHAT_FUTURE_MS);
    }
    this.shown = shown;
    return shown;
  }

  onChange(listener: () => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  canPost(): boolean {
    return !this.closed && this.host.role() === 'editor' && !this.host.part.foreign();
  }

  authorId(): string | null {
    return this.me()?.id ?? null;
  }

  post(text: string): void {
    this.writable('post');
    const problem = chatProblem(text);
    if (problem) throw new ChatError(problem, problem === 'empty' ? 'a message needs some text' : 'a message is at most 10,000 characters');
    const me = this.author();
    const now = this.host.now();
    const last = this.messages().at(-1);
    const at = last ? Math.max(now, Math.min(last.at + 1, now + CHAT_FUTURE_MS)) : now;
    const mine = this.host.part.doc.messages().filter((m) => m.author.id === me.id).map((m) => m.at);
    if (!withinRate(mine, at)) throw new ChatError('too-fast', 'too many messages in a short time; wait a moment');
    const doc = this.host.part.doc;
    let id = this.host.newId();
    for (let tries = 0; tries < 3 && doc.messages().some((m) => m.id === id); tries++) id = this.host.newId();
    doc.post({ id, author: me, at, text, editedAt: null });
  }

  edit(id: string, text: string): void {
    this.writable('edit');
    const message = this.host.part.doc.messages().find((m) => m.id === id);
    if (!message) return;
    if (message.author.id !== this.author().id) throw new NotOwnMessageError('only the author of a message can edit it');
    const problem = chatProblem(text);
    if (problem) throw new ChatError(problem, problem === 'empty' ? 'a message needs some text' : 'a message is at most 10,000 characters');
    if (text === message.text) return;
    this.host.part.doc.edit(id, text, Math.max(this.host.now(), message.at, (message.editedAt ?? -1) + 1));
  }

  remove(id: string): void {
    this.writable('remove');
    if (!this.host.part.doc.messages().some((m) => m.id === id)) return;
    this.host.part.doc.remove(id);
  }

  unread(): number {
    if (!this.markLoaded) return 0;
    const me = this.authorId() ?? '';
    const messages = this.messages();
    const late = this.late.size === 0 ? 0 : messages.filter((m) => m.author.id !== me && this.late.has(m.id)).length;
    return unread(messages, this.mark, me) + late;
  }

  markRead(): void {
    if (this.closed) return;
    const last = this.messages().at(-1);
    if (!last) return;
    const moves = this.mark === null || chatOrder(last, this.mark) > 0;
    if (!moves && this.late.size === 0) return;
    this.late.clear();
    this.early = [];
    if (moves) {
      const mark = { id: last.id, at: last.at };
      this.mark = mark;
      this.markLoaded = true;
      this.host.setReadMark(mark).catch(() => {});
    }
    this.notify();
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    this.off();
  }

  private me(): { id: string; name: string } | null {
    const account = this.host.account();
    const email = this.host.listedEmail() ?? account?.email ?? null;
    if (email === null) return this.host.shared() ? null : { id: '', name: SIGNED_OUT_AUTHOR };
    const name = account ? (account.name !== null && account.name !== '' ? account.name : account.email) : email;
    return { id: email.toLowerCase(), name: cutText(name, MAX_NAME_LENGTH) };
  }

  private author(): { id: string; name: string } {
    const me = this.me();
    if (!me) throw new ChatError('no-author', 'sign in to write: the project is shared, and this device is in its list under no account');
    return me;
  }

  rereadMark(): void {
    if (this.closed) return;
    this.host.readMark().then(
      (mark) => {
        if (!this.markLoaded || !mark || (this.mark && chatOrder(mark, this.mark) <= 0)) return;
        this.loaded(mark);
      },
      () => {},
    );
  }

  private loaded(mark: ReadMark | null): void {
    if (this.closed) return;
    if (mark && (!this.mark || chatOrder(mark, this.mark) > 0)) this.mark = mark;
    this.markLoaded = true;
    const early = this.early;
    this.early = [];
    for (const m of early) this.noteLate(m);
    this.notify();
  }

  private noteArrivals(): void {
    for (const m of this.host.part.doc.messages()) {
      if (this.known.has(m.id)) continue;
      this.known.add(m.id);
      if (this.markLoaded) this.noteLate(m);
      else this.early.push({ id: m.id, at: m.at });
    }
  }

  private noteLate(m: { id: string; at: number }): void {
    if (this.mark && chatOrder(m, this.mark) < 0) this.late.add(m.id);
  }

  private writable(what: string): void {
    this.host.assertOpen();
    if (this.host.role() === 'viewer') throw new ReadOnlyProjectError(`a viewer cannot ${what} chat messages`);
    if (this.host.part.foreign()) throw new ChatError('unreadable', 'this chat was written by a newer version of the app; it can be read there');
  }

  private notify(): void {
    if (this.closed) return;
    for (const listener of [...this.listeners]) listener();
  }
}
