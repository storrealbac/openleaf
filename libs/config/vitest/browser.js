import { playwright } from '@vitest/browser-playwright';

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
