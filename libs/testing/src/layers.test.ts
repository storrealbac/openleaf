import { describe, expect, it } from 'vitest';
import { formatTable, LAYERS, selectLayers, TEST_CONCURRENCY, TURBO_CONCURRENCY } from './layers';

describe('selectLayers', () => {
  it('runs every layer but the corpus by default, in order', () => {
    expect(selectLayers([]).map((l) => l.name)).toEqual(['static', 'core', 'adapters', 'e2e']);
  });

  it('adds the corpus with --full', () => {
    expect(selectLayers(['--full']).map((l) => l.name)).toEqual(['static', 'core', 'adapters', 'e2e', 'corpus']);
  });

  it('runs named layers only, in canonical order', () => {
    expect(selectLayers(['e2e', 'static']).map((l) => l.name)).toEqual(['static', 'e2e']);
    expect(selectLayers(['corpus']).map((l) => l.name)).toEqual(['corpus']);
  });

  it('rejects an unknown layer', () => {
    expect(() => selectLayers(['unit'])).toThrow(/unknown layer "unit"/);
  });
});

describe('formatTable', () => {
  it('prints one aligned row per layer', () => {
    const table = formatTable([
      { name: 'static', status: 'PASS', ms: 1234 },
      { name: 'e2e', status: 'FAIL', ms: 50, note: 'failed: playwright e2e' },
    ]);
    expect(table.split('\n')).toEqual([
      'layer   status  duration  note',
      '------  ------  --------  ----------------------',
      'static  PASS    1.2 s',
      'e2e     FAIL    0.1 s     failed: playwright e2e',
    ]);
  });
});

describe('what a layer may run at once', () => {
  it('gives Turborepo a limit on every run: two type checks, one package of tests', () => {
    expect(TURBO_CONCURRENCY).toMatch(/^[1-9]\d*$/);
    expect(TEST_CONCURRENCY).toMatch(/^[1-9]\d*$/);
    const turboSteps = LAYERS.flatMap((l) => l.steps).filter((s) => s.args.includes('turbo'));
    expect(turboSteps.length).toBeGreaterThan(0);
    for (const step of turboSteps) {
      const limit = step.args.includes('test') ? TEST_CONCURRENCY : TURBO_CONCURRENCY;
      expect(step.args, step.label).toContain(`--concurrency=${limit}`);
    }
    // Unless the environment asks otherwise, tests of two packages never run together.
    if (!process.env['SELFTEST_CONCURRENCY']) expect([TURBO_CONCURRENCY, TEST_CONCURRENCY]).toEqual(['2', '1']);
  });
});

describe('how a step is launched', () => {
  const steps = LAYERS.flatMap((l) => l.steps);

  it('launches every command through Bun or Node, never pnpm', () => {
    for (const step of steps) {
      expect(step.command).not.toBe('pnpm');
      expect(['bun', 'node']).toContain(step.command);
    }
  });

  it('runs each step at the root or in a folder of the repository', () => {
    for (const step of steps) if (step.cwd !== undefined) expect(step.cwd).toMatch(/^(apps|libs|packages|infra|tests)\/[\w.-]+$/);
  });

  it('builds the test app in apps/web with the test switches on and no local settings', () => {
    const e2e = LAYERS.find((l) => l.name === 'e2e');
    const build = e2e?.steps[0];
    expect(build).toMatchObject({ command: 'bun', args: ['run', 'build'], cwd: 'apps/web' });
    expect(build?.env).toEqual({
      VITE_E2E_HOOKS: '1',
      VITE_GOOGLE_CLIENT_ID: '',
      VITE_GOOGLE_API_KEY: '',
      VITE_GOOGLE_APP_ID: '',
      VITE_RELAY_URLS: '',
      VITE_ASSETS_BASE_URL: 'http://localhost:5190/',
    });
  });
});
