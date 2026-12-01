import { defineConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

// The engine measurements: run alone, never part of `vitest run`.
export default defineConfig({
  ...browserTest({ include: ['test/bench/**/*.measure.ts'] }),
  optimizeDeps: { include: ['hunspell-wasm/wasm/hunspell.js'] },
});
