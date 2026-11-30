import { readdirSync } from 'node:fs';
import { defineConfig, mergeConfig } from 'vitest/config';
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

// Every MathJax module the engine imports, and every dynamic font file, found up front, so Vite's
// dependency optimizer bundles them in one run (one copy of each module: the dynamic font files
// register their data on the font class that the engine uses) and does not reload the page mid-run
// when a test first needs one. The app's Vite config needs the same list (see the report of M4h
// Task 1).
const dynamicFonts = readdirSync(new URL('./node_modules/@mathjax/mathjax-newcm-font/mjs/chtml/dynamic/', import.meta.url))
  .filter((f) => f.endsWith('.js'))
  .map((f) => `@mathjax/mathjax-newcm-font/js/chtml/dynamic/${f}`);
const mathjaxModules = [
  '@mathjax/src/js/mathjax.js',
  '@mathjax/src/js/core/MathItem.js',
  '@mathjax/src/js/input/tex.js',
  '@mathjax/src/js/output/chtml.js',
  '@mathjax/src/js/adaptors/browserAdaptor.js',
  '@mathjax/src/js/handlers/html.js',
  '@mathjax/src/js/a11y/assistive-mml.js',
  '@mathjax/src/js/ui/safe/SafeHandler.js',
  '@mathjax/src/js/input/tex/base/BaseConfiguration.js',
  '@mathjax/src/js/input/tex/ams/AmsConfiguration.js',
  '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js',
  '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js',
  '@mathjax/src/js/input/tex/boldsymbol/BoldsymbolConfiguration.js',
  '@mathjax/src/js/input/tex/configmacros/ConfigMacrosConfiguration.js',
  '@mathjax/mathjax-newcm-font/js/chtml.js',
];

export default defineConfig(
  mergeConfig(browserTest(), {
    optimizeDeps: { include: [...mathjaxModules, ...dynamicFonts] },
    test: {
      // One file at a time: the request log and the timing test want the page to themselves.
      fileParallelism: false,
      browser: { commands: { startRequestLog, takeRequestLog } },
    },
  }),
);
