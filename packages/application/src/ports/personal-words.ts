// This person's own words for the spell check (M4f), kept on this device
// (libs/storage-local, IndexedDB), for every project and language. Never in a
// project's document: a collaborator does not get them.
//
// A word is stored as given (case kept: `Kubernetes` and `kubernetes` are two
// words). add() rejects with PersonalWordError, storing nothing, for a word
// that is empty, holds white space or a control character, or is longer than
// MAX_PERSONAL_WORD_LENGTH, and when the list already holds MAX_PERSONAL_WORDS.
// Adding a word already there, or removing one that is not, changes nothing and
// fires nothing.
export const MAX_PERSONAL_WORD_LENGTH = 100;
export const MAX_PERSONAL_WORDS = 10_000;
export class PersonalWordError extends Error {}
export interface PersonalWordsPort {                                       // this person's own words, on this device, for every project and language
  words(): Promise<readonly string[]>;                                     // sorted
  add(word: string): Promise<void>;
  remove(word: string): Promise<void>;
  onChange(listener: () => void): () => void;                              // also for a change made in another tab
}
// eslint-disable-next-line no-control-regex
const UNFIT = /[\s\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/u;
/** Why a word cannot be a personal word, or null when it can (the length and characters; not whether the list is full). */
export function personalWordProblem(word: unknown): string | null {
  if (typeof word !== 'string' || word.length === 0) return 'a personal word cannot be empty';
  if (word.length > MAX_PERSONAL_WORD_LENGTH) return `a personal word is at most ${MAX_PERSONAL_WORD_LENGTH} characters`;
  if (UNFIT.test(word)) return 'a personal word cannot hold white space or control characters';
  return null;
}
/** The order of words(): by UTF-16 code unit, the same on every device. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
