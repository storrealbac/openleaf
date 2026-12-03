import type { ChatMessage } from '@core/domain';
import type { ChatDocumentFactory } from './chat-document-port';

export { ChatPart, chatFingerprint, mergeChatBytes } from './chat';

export interface ProjectChat {
  messages(): readonly ChatMessage[];
  onChange(listener: () => void): () => void;
  canPost(): boolean;
  authorId(): string | null;
  post(text: string): void;
  edit(id: string, text: string): void;
  remove(id: string): void;
  rereadMark(): void;
  unread(): number;  markRead(): void;
}

export interface ChatPorts {
  chats: ChatDocumentFactory;
}

export { SessionChat } from './chat';
