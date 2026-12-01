// What the review slice shows the rest of the application: the session's comments and track changes.
// @core/application re-exports it from src/index.ts.
import type { TextRange } from '@core/domain';
import type { CommentMessage, CommentThread, FileTrackedChange } from '../../shared/ports/project-document';

/**
 * Comments and track changes (M4b), on the document's review section. Reading is
 * open to everyone; every change is one change of the document, saved and
 * uploaded like an edit, and compiled after only when the text changed (a
 * rejection). See review.ts.
 */
export interface ProjectReview {
  threads(path?: string): readonly CommentThread[];
  changes(path?: string): readonly FileTrackedChange[];
  isTracking(): boolean;
  onChange(listener: () => void): () => void;   // threads, suggestions or the switch changed (here, by a collaborator, by a merge from Drive), or the text changed (ranges move)
  /** The author this session writes under: the account's name, else its email, else SIGNED_OUT_AUTHOR; cut as the document stores it. */
  author(): string;
  // Every member below that takes an id throws ReviewItemGoneError when that thread, message or suggestion is not there (a collaborator may just have removed it), changing nothing.
  // Editors only; a viewer gets ReadOnlyProjectError and nothing changes. The author is the account's name (else its email, else SIGNED_OUT_AUTHOR).
  startThread(path: string, range: TextRange, text: string): CommentThread;
  reply(threadId: string, text: string): CommentMessage;
  editMessage(threadId: string, messageId: string, text: string): void;      // one's own messages only, else NotOwnMessageError
  deleteMessage(threadId: string, messageId: string): void;                  // one's own messages only, else NotOwnMessageError
  setResolved(threadId: string, resolved: boolean): void;
  deleteThread(threadId: string): void;
  setTracking(on: boolean): void;
  accept(changeId: string): void;
  reject(changeId: string): void;
  acceptAll(path?: string): number;      // how many; one change
  rejectAll(path?: string): number;      // how many; one change
}
