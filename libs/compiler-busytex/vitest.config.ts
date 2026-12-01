import { defineConfig, mergeConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

export default defineConfig(
  mergeConfig(browserTest(), {
    test: {
      globalSetup: ['test/global-setup.ts'],
      fileParallelism: false,
    },
  }),
);
