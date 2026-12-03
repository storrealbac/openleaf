import type { PersonalWordsPort } from './personal-words-port';
import type { SpellCheckPort, SpellLanguage } from './spell-check-port';

export type SpellingStatus = 'off' | 'loading' | 'ready' | 'unavailable';
export interface SpellingState { status: SpellingStatus; language: SpellLanguage; progress: { loaded: number; total: number | null } | null }
export interface ProjectSpelling {
  state(): SpellingState;
  onChange(listener: () => void): () => void;
  setEnabled(on: boolean): void;
  setLanguage(language: SpellLanguage): void;
  check(words: readonly string[]): Promise<readonly boolean[]>;
  suggest(word: string): Promise<readonly string[]>;
  learn(word: string): Promise<void>;
  unlearn(word: string): Promise<void>;
  learned(): readonly string[];
}

export interface SpellingPorts {
  spellCheck: SpellCheckPort;
  personalWords: PersonalWordsPort;
  spellLanguage: SpellLanguage;
}

export { SessionSpelling, spellingPorts } from './spelling';
