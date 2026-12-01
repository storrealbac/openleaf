import { MAX_PERSONAL_WORDS, PersonalWordError, byCodeUnit, personalWordProblem, type PersonalWordsPort } from '../personal-words-port';

export class MemoryPersonalWordsDevice {
  readonly words = new Set<string>();
  readonly tabs = new Set<MemoryPersonalWords>();
  writes = 0;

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

  notify(): void {
    for (const l of [...this.listeners]) l();
  }
}
