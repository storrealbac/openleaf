import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

export default defineConfig(
  mergeConfig(browserTest({ include: ['scripts/*.gen.ts'] }), {
    root: fileURLToPath(new URL('..', import.meta.url)),
    test: {
      globalSetup: ['test/global-setup.ts'],
      fileParallelism: false,
    },
  }),
);
