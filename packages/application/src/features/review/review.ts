import { MAX_NAME_LENGTH, cutText, type TextRange } from '@core/domain';
import type { ProjectReview } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { CommentMessage, CommentThread, FileTrackedChange, ProjectDocument } from '../../shared/ports/project-document';
import { NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR } from '../../shared/errors';

export class ReviewItemGoneError extends Error {}

export interface ReviewHost {
  readonly document: ProjectDocument;
  role(): ProjectRole;
  account(): string | null;
  now(): number;
  assertOpen(): void;
}

export class SessionReview implements ProjectReview {
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private readonly unsubscribe: (() => void)[];

  constructor(private readonly host: ReviewHost) {
    const notify = (): void => this.notify();
    this.unsubscribe = [
      host.document.review.onChange(notify),
      host.document.onChange((e) => {
        if (e.paths.size > 0) notify();
      }),
    ];
  }

  threads(path?: string): readonly CommentThread[] {
    return this.host.document.review.threads(path);
  }

  changes(path?: string): readonly FileTrackedChange[] {
    return this.host.document.review.changes(path);
  }

  isTracking(): boolean {
    return this.host.document.review.isTracking();
  }

  onChange(listener: () => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  startThread(path: string, range: TextRange, text: string): CommentThread {
    this.editorsOnly();
    return this.host.document.review.startThread(path, range, this.author(), this.host.now(), text);
  }

  reply(threadId: string, text: string): CommentMessage {
    this.editorsOnly();
    this.thread(threadId);
    return this.host.document.review.reply(threadId, this.author(), this.host.now(), text);
  }

  editMessage(threadId: string, messageId: string, text: string): void {
    this.editorsOnly();
    this.ownOnly(threadId, messageId);
    this.host.document.review.editMessage(threadId, messageId, text);
  }

  deleteMessage(threadId: string, messageId: string): void {
    this.editorsOnly();
    this.ownOnly(threadId, messageId);
    this.host.document.review.deleteMessage(threadId, messageId);
  }

  setResolved(threadId: string, resolved: boolean): void {
    this.editorsOnly();
    this.thread(threadId);
    this.host.document.review.setResolved(threadId, resolved);
  }

  deleteThread(threadId: string): void {
    this.editorsOnly();
    this.thread(threadId);
    this.host.document.review.deleteThread(threadId);
  }

  setTracking(on: boolean): void {
    this.editorsOnly();
    this.host.document.review.setTracking(on);
  }

  accept(changeId: string): void {
    this.editorsOnly();
    this.change(changeId);
    this.host.document.review.accept(changeId);
  }

  reject(changeId: string): void {
    this.editorsOnly();
    this.change(changeId);
    this.host.document.review.reject(changeId);
  }

  acceptAll(path?: string): number {
    this.editorsOnly();
    const ids = this.changes(path).map((c) => c.id);
    if (ids.length > 0) this.host.document.review.accept(ids);
    return ids.length;
  }

  rejectAll(path?: string): number {
    this.editorsOnly();
    const ids = this.changes(path).map((c) => c.id);
    if (ids.length > 0) this.host.document.review.reject(ids);
    return ids.length;
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    for (const off of this.unsubscribe) off();
  }

  author(): string {
    return cutText(this.host.account() ?? SIGNED_OUT_AUTHOR, MAX_NAME_LENGTH);
  }

  private notify(): void {
    if (this.closed) return;
    for (const listener of [...this.listeners]) listener();
  }

  private editorsOnly(): void {
    this.host.assertOpen();
    if (this.host.role() === 'viewer') throw new ReadOnlyProjectError('a viewer cannot comment, review or change the track-changes switch');
  }

  private thread(threadId: string): CommentThread {
    const thread = this.threads().find((t) => t.id === threadId);
    if (!thread) throw new ReviewItemGoneError(`no thread ${threadId}`);
    return thread;
  }

  private change(changeId: string): void {
    if (!this.changes().some((c) => c.id === changeId)) throw new ReviewItemGoneError(`no suggestion ${changeId}`);
  }

  private ownOnly(threadId: string, messageId: string): void {
    const message = this.thread(threadId).messages.find((m) => m.id === messageId);
    if (!message) throw new ReviewItemGoneError(`no message ${messageId} in thread ${threadId}`);
    if (message.author !== this.author()) throw new NotOwnMessageError('only the author of a message can edit or delete it');
  }
}
