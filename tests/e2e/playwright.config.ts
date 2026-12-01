// Playwright runs against the built app (apps/web/build/client) served on port 5201
// by apps/web/scripts/serve-build.mjs, which behaves like the production host
// (static files plus the SPA fallback). Build first, as the test build (libs/testing/src/layers.ts,
// TEST_BUILD: VITE_E2E_HOOKS=1, an empty VITE_RELAY_URLS, VITE_ASSETS_BASE_URL); `bun run selftest:e2e` does it.
//
//   bun run selftest:e2e                    build, then run the e2e project
//   bun x playwright test -c tests/e2e/playwright.config.ts --project=e2e
//
// Projects: `e2e` (tests/e2e/*.spec.ts), `corpus` (tests/corpus/**/*.spec.ts,
// run by `bun run selftest --full`) and `firefox` (the e2e tests in Desktop Firefox).
//
// A second server is the Drive simulator (libs/storage-gdrive/testing/server.mjs) on
// port 5206 (DRIVE_SIM_PORT to move it), shared by every test: e2e 30 to 52 point the
// app at it (tests/e2e/drive.ts) and reset it before each test. It accepts the tokens
// FakeAuth issues by default (fake-token-N) as one account, so two browser contexts of
// e2e 30 to 38 are one Drive; e2e 40 to 52 give each context its own account through
// its token prefix (ada-token-N, bob-token-N, cy-token-N; tests/e2e/collab.ts).
//
// A third server is the Zotero simulator (libs/refs-zotero/testing/server.mjs) on port
// 5207 (ZOTERO_SIM_PORT to move it), seeded with its fixture (keys, Ada's library with
// nested collections, groups). e2e 90 to 96 point the app at it (tests/e2e/zotero.ts)
// and reset it before each test. No test reaches the real Zotero.
//
// e2e 40 to 52 also need two Node relays (apps/relay-node) on 8788 and 8789. They are
// not web servers here: e2e 47 kills and restarts them, so each spec starts and stops
// them itself (tests/e2e/relays.ts).
import { defineConfig, devices } from '@playwright/test';

// E2E_PORT lets two checkouts run the end-to-end tests at the same time (and DRIVE_SIM_PORT).
const port = Number(process.env['E2E_PORT'] ?? 5201);
const drivePort = Number(process.env['DRIVE_SIM_PORT'] ?? 5206);
const zoteroPort = Number(process.env['ZOTERO_SIM_PORT'] ?? 5207);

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
    // A selector that matches nothing fails here, not at the 5-minute test timeout.
    actionTimeout: 60_000,
  },
  projects: [
    { name: 'e2e', testDir: '.', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'corpus', testDir: '../corpus', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    // The e2e tests again in Firefox. Not part of `bun run selftest`; run with --project=firefox.
    { name: 'firefox', testDir: '.', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: [
    {
      command: `node ../../apps/web/scripts/serve-build.mjs --port ${port}`,
      url: `http://127.0.0.1:${port}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: [
        `node ../../libs/storage-gdrive/testing/server.mjs ${drivePort}`,
        `--token-pattern '^fake-token-\\d+$'`,
        `--token-prefix 'ada-token-=ada@example.test=Ada Lovelace'`,
        `--token-prefix 'bob-token-=bob@example.test=Bob Babbage'`,
        `--token-prefix 'cy-token-=cy@example.test=Cy Young'`,
      ].join(' '),
      url: `http://localhost:${drivePort}/__sim/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `node ../../libs/refs-zotero/testing/server.mjs ${zoteroPort}`,
      url: `http://localhost:${zoteroPort}/__sim/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
