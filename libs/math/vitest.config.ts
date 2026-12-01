import { defineConfig, mergeConfig } from 'vitest/config';
import { mathOptimizeDeps } from './optimize-deps.js';
import type { BrowserCommand } from 'vitest/node';
import { browserTest } from '@lib/config/vitest/browser';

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
    optimizeDeps: { include: mathOptimizeDeps() },
    test: {
      fileParallelism: false,
      browser: { commands: { startRequestLog, takeRequestLog } },
    },
  }),
);
