import type { SpellCheckHarness } from '@core/application/testing';
import type { SpellLanguage } from '@core/application';
import { assetsFor, createHunspellSpellCheck, type HunspellSpellCheckOptions, type SpellAssets } from '../src/index';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A URL that cannot be fetched: a blob URL already revoked (no request leaves the page). */
export function deadUrl(): string {
  const url = URL.createObjectURL(new Blob(['nothing']));
  URL.revokeObjectURL(url);
  return url;
}

/** The real adapter with the real engine and dictionaries; failNextOpen makes the next dictionary unreachable. */
export function hunspellHarness(options: Omit<HunspellSpellCheckOptions, 'assets'> = {}): SpellCheckHarness & { opened: SpellLanguage[] } {
  let failNext = false;
  let delay = 0;
  const opened: SpellLanguage[] = [];
  const port = createHunspellSpellCheck({
    ...options,
    assets: async (language): Promise<SpellAssets> => {
      opened.push(language);
      if (delay > 0) await sleep(delay);
      const files = assetsFor(language);
      if (!failNext) return files;
      failNext = false;
      return { ...files, dic: deadUrl() };
    },
  });
  return {
    port,
    opened,
    failNextOpen: () => {
      failNext = true;
    },
    slow: (ms) => {
      delay = ms;
    },
  };
}
