// Vitest preset for tests that run in a real headless Chromium (Vitest browser mode).
// Use from a package's vitest.config.ts:
//   import { defineConfig } from 'vitest/config';
//   import { browserTest } from '@lib/config/vitest/browser';
//   export default defineConfig(browserTest());
// In tests: import { page, userEvent } from 'vitest/browser';
// React components: import { render } from 'vitest-browser-react';
import { playwright } from '@vitest/browser-playwright';

/**
 * @param {{ include?: string[], browsers?: ('chromium' | 'firefox')[], headless?: boolean }} [options]
 */
export function browserTest(options = {}) {
  const browsers = options.browsers ?? ['chromium'];
  return {
    test: {
      include: options.include ?? ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
      passWithNoTests: false,
      browser: {
        enabled: true,
        provider: playwright(),
        headless: options.headless ?? true,
        screenshotFailures: false,
        instances: browsers.map((browser) => ({ browser })),
      },
    },
  };
}
