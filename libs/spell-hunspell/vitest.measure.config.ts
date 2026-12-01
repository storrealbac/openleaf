import { defineConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

export default defineConfig({
  ...browserTest({ include: ['test/bench/**/*.measure.ts'] }),
  optimizeDeps: { include: ['hunspell-wasm/wasm/hunspell.js'] },
});
