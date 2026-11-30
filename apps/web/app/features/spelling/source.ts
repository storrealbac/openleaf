import { MAX_PERSONAL_WORD_LENGTH, PersonalWordError, personalWordProblem, type ProjectSpelling } from '@core/application';
import type { SpellingSource } from '@lib/editor';

/*
 * The app's SpellingSource (M4f): one per open project, handed to every editor of a LaTeX
 * file, the same object for as long as the project is open.
 *
 * The key. The editor forgets every answer when the key changes, so it changes exactly when
 * an answer can have changed:
 * - the language (the project's, changed here or by a collaborator);
 * - whether the checker is ready (before that, check() answers every word right, and the
 *   editor must ask again once the engine is loaded);
 * - the set of learned words (learned here, in another tab, or removed in the settings);
 * - a word that could not be learned: the editor dropped its marks as asked, and the key
 *   brings them back.
 * Loading progress, 'off' against 'loading' against 'unavailable', and anything else of the
 * session leave the key alone: every keystroke the editor makes uses the answers it has.
 *
 * Nothing here runs on a keystroke: check() and suggest() are the session's, called when
 * the editor decides to (after its pause, on scrolling, on opening the menu); the key is
 * recomputed only when the session's spelling says something changed.
 */

/** Why a word could not be added to "My words", for a message in words. */
export type LearnRefusal = 'full' | 'tooLong' | 'characters' | 'failed';

/** The refusal of `learn(word)` that failed with `error`. */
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

  /** For useSyncExternalStore: the key now. */
  getKey = (): string => this.current;

  /** Listens to the session's spelling until the returned function is called. */
  start(): () => void {
    this.refresh();
    return this.spelling.onChange(() => this.refresh());
  }

  /** Says why a word could not be learned (the last one set, until the returned function is called). */
  onRefused(listener: (word: string, why: LearnRefusal) => void): () => void {
    this.refused = listener;
    return () => {
      if (this.refused === listener) this.refused = () => undefined;
    };
  }

  /** Called when the key changes. */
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
      // The editor took the word's marks away: a new key puts them back.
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
    // learned() is the same array while the words are the same.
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
