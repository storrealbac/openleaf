import type { TextRange } from '@core/domain';
import type { CommentMessage, CommentThread, FileTrackedChange } from '../../shared/ports/project-document';

export interface ProjectReview {
  threads(path?: string): readonly CommentThread[];
  changes(path?: string): readonly FileTrackedChange[];
  isTracking(): boolean;
  onChange(listener: () => void): () => void;
  author(): string;
  startThread(path: string, range: TextRange, text: string): CommentThread;
  reply(threadId: string, text: string): CommentMessage;
  editMessage(threadId: string, messageId: string, text: string): void;
  deleteMessage(threadId: string, messageId: string): void;
  setResolved(threadId: string, resolved: boolean): void;
  deleteThread(threadId: string): void;
  setTracking(on: boolean): void;
  accept(changeId: string): void;
  reject(changeId: string): void;
  acceptAll(path?: string): number;
  rejectAll(path?: string): number;
}

export { SessionReview } from './review';
