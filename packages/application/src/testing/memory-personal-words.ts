import { MAX_PERSONAL_WORDS, PersonalWordError, byCodeUnit, personalWordProblem, type PersonalWordsPort } from '../ports/personal-words';

/*
 * PersonalWordsPort in memory (M4f). A MemoryPersonalWordsDevice is what one
 * browser keeps; each MemoryPersonalWords on it is one tab. A change made in
 * one tab reaches the listeners of every tab on the device after a microtask,
 * as a change from another tab does in a browser. It passes
 * personalWordsContract like the real adapter (libs/storage-local).
 */
export class MemoryPersonalWordsDevice {
  readonly words = new Set<string>();
  readonly tabs = new Set<MemoryPersonalWords>();
  /** Calls of add and remove that reached the device, for tests. */
  writes = 0;

  /** Another tab on this device. */
  tab(): MemoryPersonalWords {
    return new MemoryPersonalWords(this);
  }

  changed(): void {
    for (const tab of [...this.tabs]) queueMicrotask(() => tab.notify());
  }
}

export class MemoryPersonalWords implements PersonalWordsPort {
  private readonly listeners = new Set<() => void>();

  constructor(readonly device: MemoryPersonalWordsDevice = new MemoryPersonalWordsDevice()) {
    device.tabs.add(this);
  }

  words(): Promise<readonly string[]> {
    return Promise.resolve(Object.freeze([...this.device.words].sort(byCodeUnit)));
  }

  add(word: string): Promise<void> {
    const problem = personalWordProblem(word);
    if (problem) return Promise.reject(new PersonalWordError(problem));
    if (this.device.words.has(word)) return Promise.resolve();
    if (this.device.words.size >= MAX_PERSONAL_WORDS) return Promise.reject(new PersonalWordError(`at most ${MAX_PERSONAL_WORDS} personal words`));
    this.device.words.add(word);
    this.device.writes++;
    this.device.changed();
    return Promise.resolve();
  }

  remove(word: string): Promise<void> {
    if (!this.device.words.delete(word)) return Promise.resolve();
    this.device.writes++;
    this.device.changed();
    return Promise.resolve();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Called by the device. */
  notify(): void {
    for (const l of [...this.listeners]) l();
  }
}
