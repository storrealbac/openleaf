import { defineConfig, mergeConfig } from 'vitest/config';
import { mathOptimizeDeps } from './optimize-deps.js';
import type { BrowserCommand } from 'vitest/node';
import { browserTest } from '@lib/config/vitest/browser';

// Two browser commands (they run here in Node, beside Playwright) record every request the test
// page makes, as Playwright's browser context sees them: what test/requests.test.ts asserts on.
// (Copied from libs/spell-hunspell/vitest.config.ts.)
interface RequestLike {
  url(): string;
}
interface ContextLike {
  on(event: 'request', listener: (r: RequestLike) => void): void;
  off(event: 'request', listener: (r: RequestLike) => void): void;
}
let seen: string[] = [];
let stop: (() => void) | null = null;

const startRequestLog: BrowserCommand<[]> = (ctx) => {
  stop?.();
  seen = [];
  const context = (ctx as unknown as { page: { context(): ContextLike } }).page.context();
  const listener = (r: RequestLike): void => {
    seen.push(r.url());
  };
  context.on('request', listener);
  stop = () => context.off('request', listener);
};

const takeRequestLog: BrowserCommand<[], string[]> = () => {
  stop?.();
  stop = null;
  const out = seen;
  seen = [];
  return out;
};

export default defineConfig(
  mergeConfig(browserTest(), {
    // Every MathJax module and dynamic font file, found up front (see optimize-deps.js).
    optimizeDeps: { include: mathOptimizeDeps() },
    test: {
      // One file at a time: the request log and the timing test want the page to themselves.
      fileParallelism: false,
      browser: { commands: { startRequestLog, takeRequestLog } },
    },
  }),
);
