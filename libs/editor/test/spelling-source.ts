import type { EditorView } from '@codemirror/view';
import { vi } from 'vitest';
import type { SpellingSource } from '../src/index';
import { SPELL_PAUSE_MS } from '../src/spelling';

/**
 * A stand-in for the session's spelling: a list of wrong words, every call counted. With
 * `hold`, each check waits until the test releases it (a slow worker).
 */
export function standInSource(wrong: Iterable<string>, opts: { key?: string; hold?: boolean; suggestions?: Record<string, unknown>; learn?: boolean } = {}) {
  const words = new Set(wrong);
  const checks: string[][] = [];
  const suggests: string[] = [];
  const learned: string[] = [];
  const held: { words: readonly string[]; release(): void }[] = [];
  const source: SpellingSource & { key: string } = {
    key: opts.key ?? 'en-US',
    check(asked) {
      checks.push([...asked]);
      const answer = asked.map((w) => !words.has(w));
      if (!opts.hold) return Promise.resolve(answer);
      return new Promise((resolve) => held.push({ words: [...asked], release: () => resolve(answer) }));
    },
    suggest(word) {
      suggests.push(word);
      return Promise.resolve((opts.suggestions?.[word] ?? []) as readonly string[]);
    },
    ...(opts.learn === false
      ? {}
      : {
          learn(word: string) {
            learned.push(word);
            words.delete(word);
          },
        }),
  };
  return {
    source,
    checks,
    suggests,
    learned,
    held,
    /** Every word sent so far, in order. */
    sent: () => checks.flat(),
    wrong: words,
  };
}

/** The misspellings drawn: the text under each mark. */
export function marked(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.cm-spellingError')].map((el) => el.textContent ?? '');
}

/** Waits for the pause and a little more (the pass runs when the browser is idle). */
export const afterPause = () => new Promise((resolve) => setTimeout(resolve, SPELL_PAUSE_MS + 400));
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until the marks drawn are `expected` (in document order). */
export async function marksAre(container: HTMLElement, expected: string[], timeout = 1500): Promise<void> {
  await vi.waitFor(() => {
    if (JSON.stringify(marked(container)) !== JSON.stringify(expected)) throw new Error(`marked ${JSON.stringify(marked(container))}`);
  }, { timeout });
}

/** The text CodeMirror's live region holds now. */
export function announced(view: EditorView): string {
  return view.dom.querySelector('.cm-announced')?.textContent ?? '';
}
