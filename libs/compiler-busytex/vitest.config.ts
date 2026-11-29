import { defineConfig, mergeConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

// One test file at a time: each engine worker takes about 1.2 GB.
export default defineConfig(
  mergeConfig(browserTest(), {
    test: {
      globalSetup: ['test/global-setup.ts'],
      fileParallelism: false,
    },
  }),
);
