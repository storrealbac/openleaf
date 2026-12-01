import type { EditorView } from '@codemirror/view';
import { vi } from 'vitest';
import type { SpellingSource } from '../src/index';
import { SPELL_PAUSE_MS } from '../src/spelling';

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
    sent: () => checks.flat(),
    wrong: words,
  };
}

export function marked(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.cm-spellingError')].map((el) => el.textContent ?? '');
}

export const afterPause = () => new Promise((resolve) => setTimeout(resolve, SPELL_PAUSE_MS + 400));
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function marksAre(container: HTMLElement, expected: string[], timeout = 1500): Promise<void> {
  await vi.waitFor(() => {
    if (JSON.stringify(marked(container)) !== JSON.stringify(expected)) throw new Error(`marked ${JSON.stringify(marked(container))}`);
  }, { timeout });
}

export function announced(view: EditorView): string {
  return view.dom.querySelector('.cm-announced')?.textContent ?? '';
}
