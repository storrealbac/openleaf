// What the spelling slice shows the rest of the application: the session's spell check.
// @core/application re-exports it from src/index.ts.
import type { PersonalWordsPort } from './personal-words-port';
import type { SpellCheckPort, SpellLanguage } from './spell-check-port';

/**
 * The spell check (M4f): the project's language, this device's switch and
 * checker, and this person's own words. The editor finds the words
 * (spellWords in @core/domain) and asks check(). See spelling.ts.
 */
export type SpellingStatus = 'off' | 'loading' | 'ready' | 'unavailable';
/** The same object while nothing changed (for useSyncExternalStore). progress: while 'loading', once the engine reports it. */
export interface SpellingState { status: SpellingStatus; language: SpellLanguage; progress: { loaded: number; total: number | null } | null }
export interface ProjectSpelling {
  state(): SpellingState;
  onChange(listener: () => void): () => void;                              // state, language, or the personal words changed
  setEnabled(on: boolean): void;                                           // the device's switch. Off: nothing is loaded and the checker is closed
  setLanguage(language: SpellLanguage): void;                              // editors only (else ReadOnlyProjectError): written into the project's settings, so collaborators get it
  check(words: readonly string[]): Promise<readonly boolean[]>;            // right if the engine, the personal words or the built-in list says so. All true while not ready
  suggest(word: string): Promise<readonly string[]>;                       // best first, at most 8; none while not ready
  learn(word: string): Promise<void>;                                      // PersonalWordError for a word that cannot be one (personalWordProblem)
  unlearn(word: string): Promise<void>;
  learned(): readonly string[];                                            // sorted by code unit; the same array while unchanged
}

/** The spell check's members of the composition's Ports (src/index.ts), which spellingPorts reads. */
export interface SpellingPorts {
  spellCheck?: SpellCheckPort;
  personalWords?: PersonalWordsPort;
  spellLanguage?: SpellLanguage;
}
