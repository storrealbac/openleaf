import { defineConfig, mergeConfig } from 'vitest/config';
import type { BrowserCommand } from 'vitest/node';
import { browserTest } from '@lib/config/vitest/browser';

// Two browser commands (they run here in Node, beside Playwright) record every request the test
// page and its workers make, as Playwright's browser context sees them: what the "nothing leaves
// the browser" test asserts on (test/requests.test.ts).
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
    // Found up front, so Vite does not reload the page mid-run when a worker first imports it.
    optimizeDeps: { include: ['hunspell-wasm/wasm/hunspell.js'] },
    test: {
      // One file at a time: each holds several engine workers.
      fileParallelism: false,
      browser: { commands: { startRequestLog, takeRequestLog } },
    },
  }),
);
