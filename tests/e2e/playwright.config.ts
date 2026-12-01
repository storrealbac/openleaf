import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env['E2E_PORT'] ?? 5201);
const drivePort = Number(process.env['DRIVE_SIM_PORT'] ?? 5206);
const zoteroPort = Number(process.env['ZOTERO_SIM_PORT'] ?? 5207);

export default defineConfig({
  outputDir: '../../test-results/e2e',
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]],
  forbidOnly: !!process.env['CI'],
  retries: 0,
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    actionTimeout: 60_000,
  },
  projects: [
    { name: 'e2e', testDir: '.', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'corpus', testDir: '../corpus', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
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
