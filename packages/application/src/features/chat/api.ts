// What the chat slice shows the rest of the application: the session's chat, and the chat part of a project that
// the Drive sync writes with every upload and merges at every download. @core/application re-exports ProjectChat from
// src/index.ts.
import type { ChatMessage } from '@core/domain';
import type { ChatDocumentFactory } from './chat-document-port';

// The Drive sync carries the chat inside the project file: these are the chat's own functions, public to other slices
// through this file.
export { ChatPart, chatFingerprint, mergeChatBytes } from './chat';

/**
 * The project's chat (M4i). Everyone in the project reads it; editors write.
 * A message is plain text: show it through chatSegments (@core/domain), never
 * as HTML. Works the same with sharing off (kept on the device and in the
 * file) and offline (kept, and sent when the room is back).
 */
export interface ProjectChat {
  messages(): readonly ChatMessage[];                               // oldest first, the same order on every client; the same array while nothing changed
  onChange(listener: () => void): () => void;                       // messages, or this device's read mark, changed
  canPost(): boolean;                                               // an editor (and a chat this version can read)
  /**
   * The author id a post has now: the email (lower case) the access list gives this device's key, else the account's,
   * else '' in a project that is not shared; null in a shared one where none of them says who writes (post and edit
   * are then refused with ChatError 'no-author'). The messages with this id are one's own.
   */
  authorId(): string | null;
  post(text: string): void;                                         // ReadOnlyProjectError for a viewer; ChatError for an empty or too long text, too many too fast, or no author id
  edit(id: string, text: string): void;                             // the author only (NotOwnMessageError); a removed id: nothing
  remove(id: string): void;                                         // an editor, any message; a removed id: nothing
  /** Reads this device's stored mark again: another open page may have set a later one. onChange tells when it did. */
  rereadMark(): void;
  unread(): number;  markRead(): void;                              // this device's: others' messages after the mark, and those that came in here dated before it, until markRead()
}

/** The chat's member of the composition's Ports (src/index.ts): required, as there. */
export interface ChatPorts {
  chats: ChatDocumentFactory;
}
