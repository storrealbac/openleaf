import type { ChatMessage } from '@core/domain';

/**
 * The shared list of a project's chat messages (M4i): a document of its own,
 * beside the project's document, carried through the same room and saved as
 * the part `.project/chat.bin` of the project file. Never part of the
 * project's content: not compiled, not in a version, not exported or copied.
 *
 * What it holds is every version of every message it was given (a post, an
 * edit) and the ids removed. What it shows is the domain's
 * `chatView(versions, removed)`: an adapter MUST compute messages() with it,
 * so that every client, on any adapter, hides the same messages (too long,
 * empty, beyond the author's rate by message time, two versions of one id
 * that disagree on author or time) and orders them the same way.
 *
 * Who may make a change is the session's rule (use-cases/chat.ts and the
 * room's check in collab.ts); the document stores what it is given.
 */
export interface ChatDocument {
  messages(): readonly ChatMessage[];                               // oldest first; the same array until something changes
  /** Stores a copy of the message. An id the chat already holds (a version, or removed) is not posted again. */
  post(message: ChatMessage): void;
  /** A new version of a shown message: its text, editedAt `at`, author and time unchanged. */
  edit(id: string, text: string, at: number): void;                 // unknown id: nothing
  /** The id is removed for good; what the chat held of the message (text, author, time) is dropped. Unknown id: recorded all the same, so a late copy stays hidden. */
  remove(id: string): void;
  /** After a change that added something: 'local' for post, edit and remove; 'remote' for applyUpdate and merge. */
  onChange(listener: (origin: 'local' | 'remote') => void): () => void;
  encode(): Uint8Array;                                             // compacted: no trace of removed messages, at most MAX_CHAT_MESSAGES
  /** Throws on bytes that are not an update; an update applied twice or in any order gives the same result. */
  applyUpdate(update: Uint8Array): void;
  encodeStateVector(): Uint8Array;
  /** What a copy with this state vector lacks. Throws on bytes that are not a state vector. */
  encodeUpdateSince(vector: Uint8Array): Uint8Array;
  onUpdate(listener: (update: Uint8Array) => void): () => void;     // local changes only, to send
  /** Another saved chat (a Drive merge): afterwards this chat shows what both did. Silent for onUpdate. Bytes it cannot read change nothing. */
  merge(other: Uint8Array): void;
  /**
   * M4i addition. The author ids of the message versions an update carries
   * (posts and edits; a removal names none), without applying it; null for
   * bytes that are not an update. The room refuses an update its signer did
   * not write (collab.ts), so an adapter must name every version it would add.
   */
  authorsOf(update: Uint8Array): readonly string[] | null;
  /** Drops everything; no listener is called afterwards. */
  destroy(): void;
}

export interface ChatDocumentFactory {
  create(): ChatDocument;
  decode(bytes: Uint8Array): ChatDocument;                          // decode of bytes it cannot read: an empty chat
  /**
   * M4i addition. Whether `decode` reads these bytes (false: a newer format
   * or rubbish). The session keeps a part it cannot read and writes it back
   * unchanged, so a newer format is not destroyed by an older tab.
   */
  canRead(bytes: Uint8Array): boolean;
}
