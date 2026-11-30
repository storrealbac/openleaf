/*
 * Comments and track changes (M4b): ProjectSession.review, on top of the
 * document's review section (DocumentReview).
 *
 * Reading is open to everyone. Changing is for editors: a viewer gets
 * ReadOnlyProjectError before anything happens, so nothing changes, is saved
 * or is sent.
 *
 * The author of everything written here is the account's name, else its email,
 * else SIGNED_OUT_AUTHOR (a project used signed out, never shared). "One's own
 * message" is a message whose author equals that author; editing or deleting
 * another's throws NotOwnMessageError. A courtesy rule, not a security one:
 * every editor can already change the whole document.
 *
 * Every change is one change of the document. The session saves and uploads
 * after it as after any edit: it listens to the document's review.onChange,
 * which also fires for a collaborator's update and a merge from Drive, so those
 * are saved here too. A compile runs only when the text changed (a rejection,
 * which fires the document's onChange); a comment or an accept does not compile.
 * acceptAll and rejectAll are one change each, for collaborators and for undo.
 *
 * onChange fires when threads, suggestions or the switch changed, here, by a
 * collaborator or by a merge from Drive, and when the text changed (ranges
 * move with it). close() drops every listener.
 */
import { MAX_NAME_LENGTH, cutText, type TextRange } from '@core/domain';
import type { ProjectReview, ProjectRole } from '../index';
import type { CommentMessage, CommentThread, FileTrackedChange, ProjectDocument } from '../ports/project-document';
import { ReadOnlyProjectError } from './history';

/** Editing or deleting a message someone else wrote. */
export class NotOwnMessageError extends Error {}

/** A thread, message or suggestion id that is not there: never was, or a collaborator just removed it. Nothing changed. */
export class ReviewItemGoneError extends Error {}

/** The author a session writes when no account is signed in. Stored as this text; a view may show it translated. */
export const SIGNED_OUT_AUTHOR = 'Anonymous';

/** What the review needs from the session that owns it. */
export interface ReviewHost {
  readonly document: ProjectDocument;
  role(): ProjectRole;
  /** The account's name, else its email; null when signed out. */
  account(): string | null;
  now(): number;
  /** Throws when the session is closed. */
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

  /** The author this session writes, cut as the document stores it. */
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
