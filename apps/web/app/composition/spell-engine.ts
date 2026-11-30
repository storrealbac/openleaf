// The spell check engine's adapter, alone in a module so that its dynamic import
// (spelling.ts) gets a chunk of its own, named after this file. Never import it statically.
export { createHunspellSpellCheck } from '@lib/spell-hunspell';
