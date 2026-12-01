export const MAX_PERSONAL_WORD_LENGTH = 100;
export const MAX_PERSONAL_WORDS = 10_000;
export class PersonalWordError extends Error {}
export interface PersonalWordsPort {
  words(): Promise<readonly string[]>;
  add(word: string): Promise<void>;
  remove(word: string): Promise<void>;
  onChange(listener: () => void): () => void;
}
// eslint-disable-next-line no-control-regex
const UNFIT = /[\s\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/u;
export function personalWordProblem(word: unknown): string | null {
  if (typeof word !== 'string' || word.length === 0) return 'a personal word cannot be empty';
  if (word.length > MAX_PERSONAL_WORD_LENGTH) return `a personal word is at most ${MAX_PERSONAL_WORD_LENGTH} characters`;
  if (UNFIT.test(word)) return 'a personal word cannot hold white space or control characters';
  return null;
}
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
