// Every story runs as a test (Storybook's Vitest addon, Vitest browser mode in
// headless Chromium). Each run renders the story, fails on any axe-core
// accessibility violation (parameters.a11y.test = 'error' in preview), runs its
// play function, and compares a screenshot of the page with the reference in
// __screenshots__/ next to the story file (see .storybook/vitest.setup.ts).
//
// Projects:
// - storybook-light, storybook-dark: library stories, in English, 800 x 600.
// - feature-<language>-<theme>: the app's feature views (stories tagged `feature`,
//   in apps/web/app/features), in each UI language, light and dark, 1280 x 800.
//
// Update reference screenshots: pnpm --filter @app/storybook test:update
//
// Run one project at a time on a machine with 16 GB or less (the self-test's story layer does:
// libs/testing/src/layers.ts lists these projects by name): all ten together are ten browsers,
// and `--maxWorkers` does not limit them.
//   pnpm --filter @app/storybook exec vitest run --project feature-en-light --maxWorkers=2
import path from 'node:path';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

const configDir = path.join(import.meta.dirname, '.storybook');
// Reference screenshots depend on fonts and the OS. They are recorded on
// developer machines; CI renders and checks accessibility but does not compare
// pixels until references are recorded on the CI image (see README).
const compareScreenshots = !process.env['CI'] && process.env['STORYBOOK_SCREENSHOTS'] !== 'off';

type Theme = 'light' | 'dark';
type Locale = 'en' | 'es' | 'de' | 'fr';

function project(name: string, theme: Theme, locale: Locale, tags: { include?: string[]; exclude?: string[] }, viewport: { width: number; height: number }) {
  return {
    extends: true as const,
    plugins: [storybookTest({ configDir, initialGlobals: { theme, locale }, tags })],
    test: {
      name,
      provide: { theme, locale, compareScreenshots },
      setupFiles: [path.join(configDir, 'vitest.setup.ts')],
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: 'chromium' as const }],
        viewport,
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

const themes: Theme[] = ['light', 'dark'];
const locales: Locale[] = ['en', 'es', 'de', 'fr'];

export default defineConfig({
  // Vite finds a dependency imported only inside a Web Worker (PDF.js's worker build)
  // after the first story using it has started. On a cold cache it then optimizes that
  // dependency mid-run and reloads the page, which fails whole test files. PDF.js ships
  // as ES modules and needs no optimizing, so it is excluded: a cold run then behaves
  // like a warm one. If Vitest prints "Vite unexpectedly reloaded a test" again, the
  // dependency it names needs the same treatment.
  optimizeDeps: { exclude: ['pdfjs-dist'] },
  test: {
    // A story file's first story also pays for what the page loads on demand (the PDF viewer,
    // the parts of the workspace split off the first load), and under load that start has taken
    // 21 s. A story that is wrong still fails early: its own waits are 10 s or less.
    testTimeout: 30_000,
    projects: [
      ...themes.map((theme) => project(`storybook-${theme}`, theme, 'en', { include: ['test'], exclude: ['feature'] }, { width: 800, height: 600 })),
      ...locales.flatMap((locale) =>
        themes.map((theme) => project(`feature-${locale}-${theme}`, theme, locale, { include: ['feature'] }, { width: 1280, height: 800 })),
      ),
    ],
  },
});
