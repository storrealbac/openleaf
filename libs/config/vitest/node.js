// Vitest preset for tests that run in Node (the core, scripts, pure helpers).
// Use from a package's vitest.config.ts:
//   import { defineConfig } from 'vitest/config';
//   import { nodeTest } from '@lib/config/vitest/node';
//   export default defineConfig(nodeTest());

/**
 * @param {{ include?: string[] }} [options]
 */
export function nodeTest(options = {}) {
  return {
    test: {
      environment: 'node',
      include: options.include ?? ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx,mjs}'],
      passWithNoTests: false,
    },
  };
}
