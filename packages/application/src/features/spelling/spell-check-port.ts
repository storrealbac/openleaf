// The spell check engine (M4f): Hunspell compiled to WebAssembly, in a worker,
// with one dictionary per language (libs/spell-hunspell). Plan:
// docs/superpowers/plans/2026-11-30-m4f-spell-check.md. Nothing leaves the
// device: the only requests are for the engine and the dictionary files.
//
// Words reach the engine from files other people wrote: an adapter answers a
// boolean for any string (empty, very long, control characters, half a
// surrogate pair) without throwing, and its suggestions are plain strings.
export type SpellLanguage = 'en-US' | 'en-GB' | 'es' | 'de' | 'fr';
export const SPELL_LANGUAGES: readonly SpellLanguage[] = Object.freeze(['en-US', 'en-GB', 'es', 'de', 'fr']);
/** Whether a value (from a document, another device, the URL) is one of SPELL_LANGUAGES. */
export const isSpellLanguage = (value: unknown): value is SpellLanguage => typeof value === 'string' && (SPELL_LANGUAGES as readonly string[]).includes(value);
/** No WebAssembly, or the engine or the dictionary could not be loaded. */
export class SpellUnavailableError extends Error {}
export interface SpellChecker {                                            // one language, loaded
  readonly language: SpellLanguage;
  check(words: readonly string[], opts?: { signal?: AbortSignal }): Promise<readonly boolean[]>;   // true: spelled right. Same order as given
  suggest(word: string, opts?: { signal?: AbortSignal }): Promise<readonly string[]>;              // best first, at most 8
  close(): void;                                                           // frees the worker; later calls reject
}
export interface SpellCheckPort {
  open(language: SpellLanguage, opts?: { signal?: AbortSignal; onProgress?(p: { loaded: number; total: number | null }): void }): Promise<SpellChecker>;
}
