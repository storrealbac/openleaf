/*
 * The project's chat (M4i): ProjectSession.chat, on top of a ChatDocument.
 *
 * Reading is open to everyone. Writing is for editors: a viewer's post, edit
 * and remove throw ReadOnlyProjectError before anything changes, is saved or
 * is sent. An editor edits only their own messages (NotOwnMessageError
 * otherwise) and removes any message.
 *
 * The limits are checked here before a message is written (ChatError), and
 * again on every copy for whatever it holds, by the domain's chatView inside
 * the ChatDocument: a message too long, empty or beyond its author's rate (by
 * the messages' own times) is hidden on every client and left out of the next
 * encode(). A message dated more than CHAT_FUTURE_MS ahead of this device's
 * clock is not shown here until then; it is kept, so a peer with a clock
 * running ahead loses nothing. Who may write a message is also checked where
 * it is received: the room refuses a chat update whose message versions name
 * an author other than its signer (collab.ts).
 *
 * The author id of a message is the email, in lower case, that the access list
 * gives this device's key: what every receiver compares a message with, so it
 * holds whatever the account is (a sign-in window is open, a sign-out in
 * another tab, another account on this device). A key the list does not have
 * (not shared, or not listed yet): the account's email. Signed out in a project
 * that is not shared, the id is ''. In a shared one no id can be given then:
 * post and edit are refused (ChatError 'no-author'), because the room would
 * refuse the message and, for good, the session's later ones. The name is the
 * account's name, else its email, else the listed email, else SIGNED_OUT_AUTHOR.
 *
 * What this device has read is its own: a mark (the last message read, by id
 * and time) kept through the project store's readMark and setReadMark, never
 * in the chat, never sent; it only moves forward, here as in the store.
 * unread() is 0 until the mark is loaded. A message that comes in dated before
 * the mark (written offline, or by a clock behind another's) was not displayed
 * either: it counts until markRead(). That part is this session's alone, so
 * such a message may count here although another tab displayed it.
 *
 * The chat is not content: a chat-only change marks no file as changed,
 * compiles nothing and makes no version; the session saves it (locally, and by
 * the elected saver to Drive) like any change.
 */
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

/** A message that cannot be written: an empty or too long text, too many too fast, a chat this version cannot read, or no author id to write it under. Nothing changed. */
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

/**
 * The chat part of a project as the session holds it: the document, or, when
 * the stored or downloaded part is one this version cannot read, those bytes,
 * kept and written back unchanged (with an empty document beside them, which
 * takes no posts).
 */
export class ChatPart {
  readonly doc: ChatDocument;
  private foreignBytes: Uint8Array | null = null;
  /** The part was loaded, or the chat changed: it is written even when it shows nothing (its removals count). */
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

  /** The part was written by a newer version: kept as it is. */
  foreign(): boolean {
    return this.foreignBytes !== null;
  }

  /** What the project file and the store hold: the unread part as it is, else the compacted chat, else null (no chat ever). */
  bytes(): Uint8Array | null {
    if (this.foreignBytes) return this.foreignBytes.slice();
    return this.touched || this.doc.messages().length > 0 ? this.doc.encode() : null;
  }

  /** What syncFingerprint counts of the chat (null: nothing, so a project without chat keeps its fingerprint). */
  fingerprint(): string | null {
    if (this.foreignBytes) return `foreign:${fingerprint(this.foreignBytes)}`;
    return messagesFingerprint(this.doc.messages());
  }

  /** Another saved chat part (a Drive merge, a stored copy): merged when readable; one this version cannot read replaces what is written. */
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

/** The fingerprint of a list of messages; null for none. */
function messagesFingerprint(messages: readonly ChatMessage[]): string | null {
  if (messages.length === 0) return null;
  const rows = messages.map((m) => [m.id, m.author.id, m.author.name, m.at, m.text, m.editedAt]);
  return fingerprint(encoder.encode(JSON.stringify(rows)));
}

/** The chat fingerprint of a saved part (null: none, or nothing shown). */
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

/** Two saved chat parts as one (a stored copy and a newer one): null when neither has a chat. */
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

// --- the session's chat ---

/** What the chat needs from the session that owns it. */
export interface ChatHost {
  readonly part: ChatPart;
  role(): ProjectRole;
  /** The signed-in account, or null. */
  account(): { email: string; name: string | null } | null;
  /** The project has an access list: messages go to the room, signed with this device's key. */
  shared(): boolean;
  /** The email the access list gives this device's key, or null when it gives none. */
  listedEmail(): string | null;
  now(): number;
  newId(): string;
  readMark(): Promise<ReadMark | null>;
  setReadMark(mark: ReadMark): Promise<void>;
  /** Throws when the session is closed. */
  assertOpen(): void;
}

export class SessionChat implements ProjectChat {
  private readonly listeners = new Set<() => void>();
  private readonly off: () => void;
  private closed = false;
  private mark: ReadMark | null = null;
  private markLoaded = false;
  /** The ids of the messages this session has held. */
  private readonly known: Set<string>;
  /** Messages that came in before the stored mark was read: which of them are late is known with it. */
  private early: { id: string; at: number }[] = [];
  /** The ids that came in dated before the mark, and were not displayed since. */
  private readonly late = new Set<string>();
  /** messages() as last given, the document's list it came from, and when a hidden future message is due. */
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
    const mine = this.host.part.doc.messages().filter((m) => m.author.id === me.id).map((m) => m.at);
    if (!withinRate(mine, now)) throw new ChatError('too-fast', 'too many messages in a short time; wait a moment');
    const doc = this.host.part.doc;
    // The app's id source; an id the chat already holds would not be posted, so a fresh one is drawn.
    let id = this.host.newId();
    for (let tries = 0; tries < 3 && doc.messages().some((m) => m.id === id); tries++) id = this.host.newId();
    doc.post({ id, author: me, at: now, text, editedAt: null });
  }

  edit(id: string, text: string): void {
    this.writable('edit');
    const message = this.host.part.doc.messages().find((m) => m.id === id);
    // Removed meanwhile (by its author on another device, or by another editor): nothing to edit.
    if (!message) return;
    if (message.author.id !== this.author().id) throw new NotOwnMessageError('only the author of a message can edit it');
    const problem = chatProblem(text);
    if (problem) throw new ChatError(problem, problem === 'empty' ? 'a message needs some text' : 'a message is at most 10,000 characters');
    if (text === message.text) return;
    // Later than the edit it replaces: every copy shows the latest by its time, whatever the clocks of the two said.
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
      this.host.setReadMark(mark).catch(() => {
        // A mark that could not be stored lasts as long as the session.
      });
    }
    this.notify();
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    this.off();
  }

  /** The author this session writes; null when the project is shared and nothing says whose messages these are. */
  private me(): { id: string; name: string } | null {
    const account = this.host.account();
    const email = this.host.listedEmail() ?? account?.email ?? null;
    if (email === null) return this.host.shared() ? null : { id: '', name: SIGNED_OUT_AUTHOR };
    const name = account ? (account.name !== null && account.name !== '' ? account.name : account.email) : email;
    return { id: email.toLowerCase(), name: cutText(name, MAX_NAME_LENGTH) };
  }

  /** me(), or the refusal. */
  private author(): { id: string; name: string } {
    const me = this.me();
    if (!me) throw new ChatError('no-author', 'sign in to write: the project is shared, and this device is in its list under no account');
    return me;
  }

  rereadMark(): void {
    if (this.closed) return;
    this.host.readMark().then(
      (mark) => {
        // Nothing later there, or the first read is still out: that one says it.
        if (!this.markLoaded || !mark || (this.mark && chatOrder(mark, this.mark) <= 0)) return;
        this.loaded(mark);
      },
      () => {
        // A store that cannot say changes nothing.
      },
    );
  }

  /** The stored mark was read (null: none, or it cannot be). One set here meanwhile stays when it is later. */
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

  /** The mark's own message was displayed by whoever set the mark (another tab, when this copy lacked it): not late. */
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
