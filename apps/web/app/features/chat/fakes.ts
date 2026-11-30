// A ProjectChat for the chat stories and the model's tests: messages by anyone
// at any time, kept in memory, with the session's rules (an editor writes, a
// viewer reads; only the author edits; the limits of @core/domain; the unread
// count against a read mark). Not used by the app itself, which uses
// ProjectSession.chat.
import { ChatError, NotOwnMessageError, ReadOnlyProjectError, type ChatMessage, type ProjectChat } from '@core/application';
import { chatOrder, chatProblem, unread, withinRate } from '@core/domain';

export interface StoryChatOptions {
  /** The account writing here. */
  me: { id: string; name: string };
  messages?: readonly ChatMessage[];
  role?: 'editor' | 'viewer';
  /** The chat part was written by a newer version: nothing shown, nothing written. */
  unreadable?: boolean;
  /** This device's read mark: by default everything given is read. */
  readUpTo?: { id: string; at: number } | null;
  now: () => number;
}

export class StoryChat implements ProjectChat {
  private list: readonly ChatMessage[];
  private mark: { id: string; at: number } | null;
  private readonly listeners = new Set<() => void>();
  private seq = 0;
  /** Calls of markRead, for tests and stories. */
  markReadCalls = 0;

  constructor(private readonly options: StoryChatOptions) {
    this.list = options.unreadable ? [] : [...(options.messages ?? [])].sort(chatOrder);
    const last = this.list.at(-1);
    this.mark = options.readUpTo !== undefined ? options.readUpTo : last ? { id: last.id, at: last.at } : null;
  }

  messages(): readonly ChatMessage[] {
    return this.list;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  canPost(): boolean {
    return this.options.role !== 'viewer' && !this.options.unreadable;
  }

  post(text: string): void {
    this.writable();
    const problem = chatProblem(text);
    if (problem) throw new ChatError(problem, problem);
    const me = this.options.me;
    const now = this.options.now();
    const mine = this.list.filter((m) => m.author.id === me.id).map((m) => m.at);
    if (!withinRate(mine, now)) throw new ChatError('too-fast', 'too fast');
    this.set([...this.list, { id: `story-${++this.seq}`, author: { ...me }, at: now, text, editedAt: null }]);
  }

  edit(id: string, text: string): void {
    this.writable();
    const m = this.list.find((x) => x.id === id);
    if (!m) return;
    if (m.author.id !== this.options.me.id) throw new NotOwnMessageError('not yours');
    const problem = chatProblem(text);
    if (problem) throw new ChatError(problem, problem);
    if (text === m.text) return;
    this.set(this.list.map((x) => (x.id === id ? { ...x, text, editedAt: Math.max(this.options.now(), x.at) } : x)));
  }

  remove(id: string): void {
    this.writable();
    if (!this.list.some((m) => m.id === id)) return;
    this.set(this.list.filter((m) => m.id !== id));
  }

  unread(): number {
    return unread(this.list, this.mark, this.options.me.id);
  }

  markRead(): void {
    this.markReadCalls++;
    const last = this.list.at(-1);
    if (!last || (this.mark && this.mark.id === last.id && this.mark.at === last.at)) return;
    this.mark = { id: last.id, at: last.at };
    this.notify();
  }

  /** A message from someone else arrives (through the room). */
  receive(message: ChatMessage): void {
    this.set([...this.list, message].sort(chatOrder));
  }

  private writable(): void {
    if (this.options.role === 'viewer') throw new ReadOnlyProjectError('a viewer cannot write chat messages');
    if (this.options.unreadable) throw new ChatError('unreadable', 'unreadable');
  }

  private set(list: readonly ChatMessage[]): void {
    this.list = list;
    this.notify();
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }
}
