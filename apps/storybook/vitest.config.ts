// Every story runs as a test (Storybook's Vitest addon, Vitest browser mode in
// headless Chromium), once per theme. Each run renders the story, fails on any
// axe-core accessibility violation (parameters.a11y.test = 'error' in preview),
// runs its play function, and compares a screenshot of the page with the
// reference in __screenshots__/ next to the story file (see .storybook/vitest.setup.ts).
//
// Update reference screenshots: pnpm --filter @app/storybook test:update
import path from 'node:path';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

const configDir = path.join(import.meta.dirname, '.storybook');
// Reference screenshots depend on fonts and the OS. They are recorded on
// developer machines; CI renders and checks accessibility but does not compare
// pixels until references are recorded on the CI image (see README).
const compareScreenshots = !process.env['CI'] && process.env['STORYBOOK_SCREENSHOTS'] !== 'off';

function themeProject(theme: 'light' | 'dark') {
  return {
    extends: true as const,
    plugins: [storybookTest({ configDir, initialGlobals: { theme } })],
    test: {
      name: `storybook-${theme}`,
      provide: { theme, compareScreenshots },
      setupFiles: [path.join(configDir, 'vitest.setup.ts')],
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: 'chromium' as const }],
        viewport: { width: 800, height: 600 },
        screenshotFailures: false,
        expect: {
          toMatchScreenshot: {
            comparatorName: 'pixelmatch' as const,
            comparatorOptions: { threshold: 0.2, allowedMismatchedPixelRatio: 0.01 },
          },
        },
      },
    },
  };
}

export default defineConfig({
  // Vite finds a dependency imported only inside a Web Worker (PDF.js's worker build)
  // after the first story using it has started. On a cold cache it then optimizes that
  // dependency mid-run and reloads the page, which fails whole test files. PDF.js ships
  // as ES modules and needs no optimizing, so it is excluded: a cold run then behaves
  // like a warm one. If Vitest prints "Vite unexpectedly reloaded a test" again, the
  // dependency it names needs the same treatment.
  optimizeDeps: { exclude: ['pdfjs-dist'] },
  test: {
    projects: [themeProject('light'), themeProject('dark')],
  },
});
