// Playwright runs against the built app (apps/web/build/client) served on port 5201
// by apps/web/scripts/serve-build.mjs, which behaves like the production host
// (static files plus the SPA fallback). Build first: pnpm --filter @app/web build.
//
//   pnpm selftest:e2e                       build, then run the e2e project
//   pnpm exec playwright test -c tests/e2e/playwright.config.ts --project=e2e
//
// Projects: `e2e` (tests/e2e/*.spec.ts), `corpus` (tests/corpus/**/*.spec.ts,
// run by `pnpm selftest --full`) and `firefox` (the e2e tests in Desktop Firefox).
import { defineConfig, devices } from '@playwright/test';

// E2E_PORT lets two checkouts run the end-to-end tests at the same time.
const port = Number(process.env['E2E_PORT'] ?? 5201);

export default defineConfig({
  outputDir: '../../test-results/e2e',
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]],
  forbidOnly: !!process.env['CI'],
  retries: 0,
  // Each page running the engine uses about 1.2 GB: one at a time.
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'e2e', testDir: '.', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'corpus', testDir: '../corpus', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    // The e2e tests again in Firefox. Not part of `pnpm selftest`; run with --project=firefox.
    { name: 'firefox', testDir: '.', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: {
    command: `node ../../apps/web/scripts/serve-build.mjs --port ${port}`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
