export type LayerName = 'static' | 'core' | 'adapters' | 'e2e' | 'corpus';

export interface Step {
  label: string;
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
  cwd?: string;
}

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
  fullOnly?: boolean;
}

const ASKED: string | null = /^[1-9]\d*$/.test(process.env['SELFTEST_CONCURRENCY'] ?? '') ? (process.env['SELFTEST_CONCURRENCY'] as string) : null;

export const TURBO_CONCURRENCY: string = ASKED ?? '2';

export const TEST_CONCURRENCY: string = ASKED ?? '1';

const turbo = (task: string, filters: readonly string[]): Step => ({
  label: `turbo run ${task} ${filters.join(' ')}`,
  command: 'bun',
  args: ['x', 'turbo', 'run', task, ...filters.map((f) => `--filter=${f}`), `--concurrency=${task === 'test' ? TEST_CONCURRENCY : TURBO_CONCURRENCY}`, '--output-logs=errors-only'],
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

export function selectLayers(argv: readonly string[]): Layer[] {
  const full = argv.includes('--full');
  const names = argv.filter((a) => a !== '--full');
  for (const name of names) {
    if (!LAYERS.some((l) => l.name === name)) {
      throw new Error(`unknown layer "${name}"; expected one of ${LAYERS.map((l) => l.name).join(', ')}`);
    }
  }
  if (names.length > 0) return LAYERS.filter((l) => names.includes(l.name));
  return LAYERS.filter((l) => full || !l.fullOnly);
}

export interface LayerResult {
  name: LayerName;
  status: 'PASS' | 'FAIL' | 'SKIP';
  ms: number;
  note?: string;
}

export function formatTable(results: readonly LayerResult[]): string {
  const rows = results.map((r) => [r.name, r.status, `${(r.ms / 1000).toFixed(1)} s`, r.note ?? '']);
  const header = ['layer', 'status', 'duration', 'note'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)));
  const line = (cells: readonly string[]) => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ').trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}
