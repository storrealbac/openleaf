// The self-test layers, in the order `bun run selftest` runs them. Each layer is a
// list of commands, run from the repository root unless a step names its own folder;
// a layer passes when every command exits 0. Every command goes through Bun (`bun x`
// or `bun run`), and the tools themselves still run on Node: Bun honours their
// `#!/usr/bin/env node` line when Node is on PATH. Plain data plus one pure
// function, so it is unit-tested and also loaded directly by bin/selftest.mjs
// (Node strips the types).

export type LayerName = 'static' | 'core' | 'adapters' | 'components' | 'e2e' | 'corpus';

export interface Step {
  /** Shown in the output before the command runs. */
  label: string;
  command: string;
  args: readonly string[];
  /** Extra environment for this command only. */
  env?: Readonly<Record<string, string>>;
  /** The folder the command runs in, relative to the repository root (the root when absent). */
  cwd?: string;
}

/**
 * The app build that the end-to-end layers test. VITE_E2E_HOOKS turns on the page's
 * test switches (the Drive simulator, a context's fake account, its relays, the Picker
 * stand-in); a deployed build never has it. The empty Google settings and relay list keep
 * a developer's own, from a local env file, out of the test build: e2e 10 expects Google
 * and the relay "not configured", and e2e 40 to 52 give each page its relays at run time.
 * The TeX files' address is stated for the same reason: it is the app's own default
 * (apps/web/app/composition/production.ts), and a production env file on the computer
 * (apps/web/.env.production.local, which `vite build` reads) would otherwise send the test
 * build to the published files, which refuse a localhost page: that failed the whole corpus
 * layer on 2026-11-30.
 */
const TEST_BUILD: Step = {
  label: 'build web (test build)',
  command: 'bun',
  args: ['run', 'build'],
  cwd: 'apps/web',
  env: {
    VITE_E2E_HOOKS: '1',
    VITE_GOOGLE_CLIENT_ID: '',
    VITE_GOOGLE_API_KEY: '',
    VITE_GOOGLE_APP_ID: '',
    VITE_RELAY_URLS: '',
    VITE_ASSETS_BASE_URL: 'http://localhost:5190/',
  },
};

export interface Layer {
  name: LayerName;
  what: string;
  steps: readonly Step[];
  /** Runs only with --full or when named explicitly. */
  fullOnly?: boolean;
}

const ASKED: string | null = /^[1-9]\d*$/.test(process.env['SELFTEST_CONCURRENCY'] ?? '') ? (process.env['SELFTEST_CONCURRENCY'] as string) : null;

/**
 * How many type checks Turborepo runs at once. Two unless SELFTEST_CONCURRENCY says otherwise:
 * a type check takes about a gigabyte, and Turborepo's default of ten at once has run a 15 GB
 * machine out of memory.
 */
export const TURBO_CONCURRENCY: string = ASKED ?? '2';

/**
 * How many packages' tests Turborepo runs at once. One unless SELFTEST_CONCURRENCY says
 * otherwise: a library's tests run in a real browser, and the TeX engine's take about 3 GB;
 * two libraries at once left 1.4 GB free on a 15 GB machine with a browser open.
 */
export const TEST_CONCURRENCY: string = ASKED ?? '1';

const turbo = (task: string, filters: readonly string[]): Step => ({
  label: `turbo run ${task} ${filters.join(' ')}`,
  command: 'bun',
  args: ['x', 'turbo', 'run', task, ...filters.map((f) => `--filter=${f}`), `--concurrency=${task === 'test' ? TEST_CONCURRENCY : TURBO_CONCURRENCY}`, '--output-logs=errors-only'],
});

/**
 * The browser projects of apps/storybook/vitest.config.ts, by name: the library stories in two
 * themes, then the app's screens in four languages and two themes. The story layer runs them one
 * after the other: started together (`vitest run` with no project) they are ten browsers at
 * once, which ran a 15 GB machine out of memory twice; `--maxWorkers` does not limit them.
 */
export const STORY_PROJECTS: readonly string[] = [
  'storybook-light',
  'storybook-dark',
  ...['en', 'es', 'de', 'fr'].flatMap((locale) => ['light', 'dark'].map((theme) => `feature-${locale}-${theme}`)),
];

const stories = (project: string): Step => ({
  label: `stories: ${project}`,
  command: 'bun',
  args: ['x', 'vitest', 'run', '--project', project, '--maxWorkers=2'],
  cwd: 'apps/storybook',
});

export const LAYERS: readonly Layer[] = [
  {
    name: 'static',
    what: 'types, import rules, untranslated strings, missing translations, bundle size',
    steps: [
      turbo('typecheck', []),
      { label: 'tsc tests/', command: 'bun', args: ['x', 'tsc', '-p', 'tests/tsconfig.json'] },
      { label: 'eslint', command: 'bun', args: ['x', 'eslint', '--max-warnings', '0', '.'] },
      { label: 'i18n check', command: 'bun', args: ['run', 'check'], cwd: 'libs/i18n' },
      // The last build of apps/web, if there is one (the e2e layer makes it): what each page loads, against bundle-budgets.json.
      { label: 'bundle size', command: 'node', args: ['libs/testing/bin/bundle-size.mjs'] },
    ],
  },
  {
    name: 'core',
    what: 'domain rules and use cases against fakes (Node)',
    steps: [turbo('test', ['./packages/*'])],
  },
  {
    name: 'adapters',
    what: 'adapter contract suites and library tests (real Chromium)',
    steps: [turbo('test', ['./libs/*', '@app/web'])],
  },
  {
    name: 'components',
    what: 'every story, light and dark: render, accessibility, screenshot',
    steps: STORY_PROJECTS.map(stories),
  },
  {
    name: 'e2e',
    what: 'the built app in headless Chromium (Playwright)',
    steps: [
      TEST_BUILD,
      {
        label: 'playwright e2e',
        command: 'bun',
        args: ['x', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.ts', '--project=e2e'],
      },
    ],
  },
  {
    name: 'corpus',
    what: 'real templates compile to the expected PDF (Playwright)',
    fullOnly: true,
    steps: [
      TEST_BUILD,
      {
        label: 'playwright corpus',
        command: 'bun',
        args: ['x', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.ts', '--project=corpus'],
      },
    ],
  },
];

const STORIES_FLAG = '--stories=';

/**
 * Which layers to run for the given CLI arguments: named layers in their
 * canonical order, or every layer (corpus only with --full).
 * `--stories=a,b` keeps only those browser projects in the components layer, in their
 * canonical order: the hosted self-test gives each project its own machine
 * (.github/workflows/selftest.yml), so the ten run at the same time there.
 * Throws on an unknown argument.
 */
export function selectLayers(argv: readonly string[]): Layer[] {
  const full = argv.includes('--full');
  const storiesArg = argv.find((a) => a.startsWith(STORIES_FLAG));
  const names = argv.filter((a) => a !== '--full' && !a.startsWith(STORIES_FLAG));
  for (const name of names) {
    if (!LAYERS.some((l) => l.name === name)) {
      throw new Error(`unknown layer "${name}"; expected one of ${LAYERS.map((l) => l.name).join(', ')}`);
    }
  }
  const selected = names.length > 0 ? LAYERS.filter((l) => names.includes(l.name)) : LAYERS.filter((l) => full || !l.fullOnly);
  if (storiesArg === undefined) return selected;

  const wanted = storiesArg.slice(STORIES_FLAG.length).split(',').filter((p) => p !== '');
  if (wanted.length === 0) throw new Error(`--stories= needs a project; expected one or more of ${STORY_PROJECTS.join(', ')}`);
  for (const project of wanted) {
    if (!STORY_PROJECTS.includes(project)) {
      throw new Error(`unknown story project "${project}"; expected one of ${STORY_PROJECTS.join(', ')}`);
    }
  }
  if (!selected.some((l) => l.name === 'components')) throw new Error('--stories= needs the components layer in the run');
  return selected.map((l) => (l.name === 'components' ? { ...l, steps: STORY_PROJECTS.filter((p) => wanted.includes(p)).map(stories) } : l));
}

export interface LayerResult {
  name: LayerName;
  status: 'PASS' | 'FAIL' | 'SKIP';
  ms: number;
  note?: string;
}

/** The summary table printed at the end of a run. */
export function formatTable(results: readonly LayerResult[]): string {
  const rows = results.map((r) => [r.name, r.status, `${(r.ms / 1000).toFixed(1)} s`, r.note ?? '']);
  const header = ['layer', 'status', 'duration', 'note'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)));
  const line = (cells: readonly string[]) => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ').trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}
