import { defineConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

// The engine measurements of Task 2, Step 1: run alone, never part of `vitest run`.
export default defineConfig({
  ...browserTest({ include: ['test/bench/**/*.measure.ts'] }),
  optimizeDeps: { include: ['hunspell-wasm/wasm/hunspell.js'] },
});
