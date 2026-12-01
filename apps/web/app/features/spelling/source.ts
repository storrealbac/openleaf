import { MAX_PERSONAL_WORD_LENGTH, PersonalWordError, personalWordProblem, type ProjectSpelling } from '@core/application';
import type { SpellingSource } from '@lib/editor';

export type LearnRefusal = 'full' | 'tooLong' | 'characters' | 'failed';

export function refusalOf(word: string, error: unknown): LearnRefusal {
  if (!(error instanceof PersonalWordError)) return 'failed';
  const problem = personalWordProblem(word);
  if (problem === null) return 'full';
  return word.length > MAX_PERSONAL_WORD_LENGTH ? 'tooLong' : 'characters';
}

export class ProjectSpellingSource implements SpellingSource {
  private current: string;
  private learnedList: readonly string[];
  private learnedVersion = 0;
  private refusals = 0;
  private readonly listeners = new Set<() => void>();
  private refused: (word: string, why: LearnRefusal) => void = () => undefined;

  constructor(private readonly spelling: ProjectSpelling) {
    this.learnedList = spelling.learned();
    this.current = this.compute();
  }

  get key(): string {
    return this.current;
  }

  getKey = (): string => this.current;

  start(): () => void {
    this.refresh();
    return this.spelling.onChange(() => this.refresh());
  }

  onRefused(listener: (word: string, why: LearnRefusal) => void): () => void {
    this.refused = listener;
    return () => {
      if (this.refused === listener) this.refused = () => undefined;
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  check = (words: readonly string[]): Promise<readonly boolean[]> => this.spelling.check(words);

  suggest = (word: string): Promise<readonly string[]> => this.spelling.suggest(word);

  learn = (word: string): void => {
    this.spelling.learn(word).catch((error: unknown) => {
      this.refusals++;
      this.refresh();
      this.refused(word, refusalOf(word, error));
    });
  };

  private compute(): string {
    const { status, language } = this.spelling.state();
    return `${language}|${status === 'ready' ? 'ready' : 'waiting'}|${this.learnedVersion}|${this.refusals}`;
  }

  private refresh(): void {
    const learned = this.spelling.learned();
    if (learned !== this.learnedList) {
      this.learnedList = learned;
      this.learnedVersion++;
    }
    const next = this.compute();
    if (next === this.current) return;
    this.current = next;
    for (const l of [...this.listeners]) l();
  }
}
