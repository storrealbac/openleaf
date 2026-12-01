export type SpellLanguage = 'en-US' | 'en-GB' | 'es' | 'de' | 'fr';
export const SPELL_LANGUAGES: readonly SpellLanguage[] = Object.freeze(['en-US', 'en-GB', 'es', 'de', 'fr']);
export const isSpellLanguage = (value: unknown): value is SpellLanguage => typeof value === 'string' && (SPELL_LANGUAGES as readonly string[]).includes(value);
export class SpellUnavailableError extends Error {}
export interface SpellChecker {
  readonly language: SpellLanguage;
  check(words: readonly string[], opts?: { signal?: AbortSignal }): Promise<readonly boolean[]>;
  suggest(word: string, opts?: { signal?: AbortSignal }): Promise<readonly string[]>;
  close(): void;
}
export interface SpellCheckPort {
  open(language: SpellLanguage, opts?: { signal?: AbortSignal; onProgress?(p: { loaded: number; total: number | null }): void }): Promise<SpellChecker>;
}
