// Nothing leaves the browser: opening a language fetches the engine and that language's two
// files from the page's own origin, and nothing else (besides the worker's own modules, which a
// build puts in one chunk).
import { describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { SPELL_LANGUAGES } from '@core/application';
import { assetsFor, createHunspellSpellCheck } from '../src/index';

declare module 'vitest/browser' {
  interface BrowserCommands {
    startRequestLog: () => Promise<void>;
    takeRequestLog: () => Promise<string[]>;
  }
}

const isData = (url: string): boolean => /\.(aff|dic|wasm)(\?|$)/.test(new URL(url).pathname + new URL(url).search);

describe('requests', () => {
  it('opening a language requests only the engine and that language\'s .aff and .dic, from the page\'s origin', { timeout: 60_000 }, async () => {
    const port = createHunspellSpellCheck();
    for (const language of ['de', 'fr'] as const) {
      await commands.startRequestLog();
      const checker = await port.open(language);
      expect(await checker.check(['Haus'])).toHaveLength(1);
      checker.close();
      const seen = await commands.takeRequestLog();
      const want = assetsFor(language);
      expect(seen.every((url) => new URL(url).origin === location.origin), seen.join('\n')).toBe(true);
      const data = [...new Set(seen.filter(isData))].sort();
      expect(data).toEqual([want.wasm, want.aff, want.dic].sort());
      // Every other request is a JavaScript module of the worker, from the same server.
      for (const url of seen.filter((u) => !isData(u))) expect(url, url).toMatch(/\.(ts|js|mjs)(\?|$)|\/@vite\/|\/@id\/|\/@fs\//);
      for (const other of SPELL_LANGUAGES.filter((l) => l !== language && !(language === 'de' && l === 'fr'))) {
        const theirs = assetsFor(other);
        if (theirs.dic !== want.dic) expect(seen).not.toContain(theirs.dic);
      }
    }
  });
});
