// Proves openleaf/test-hooks-in-composition: the end-to-end globals are read only in page-hooks.ts.
import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = 'openleaf/test-hooks-in-composition';

// The first call loads ESLint and the whole configuration; see boundaries.test.mjs.
describe('end-to-end test globals', { timeout: 30_000 }, () => {
  it('fails when a composition module, a feature, the core or an adapter reads one', async () => {
    for (const path of [
      'apps/web/app/composition/drive.ts',
      'apps/web/app/features/x/fixture.ts',
      'apps/web/app/routes/fixture.tsx',
      'packages/application/src/fixture.ts',
      'libs/storage-gdrive/src/fixture.ts',
    ]) {
      const errors = await ruleErrors(RULE, 'reads-test-hook.ts', path);
      expect(errors.map((e) => e.line), path).toEqual([3, 4, 5, 6]);
      expect(errors[0]?.message, path).toContain('page-hooks.ts');
    }
  });

  it('passes in page-hooks.ts and in tests, and on hooks the app installs for the tests', async () => {
    for (const path of ['apps/web/app/composition/page-hooks.ts', 'tests/e2e/fixture.ts', 'apps/web/test/fixture.test.ts']) {
      expect(await ruleErrors(RULE, 'reads-test-hook.ts', path), path).toEqual([]);
    }
    expect(await ruleErrors(RULE, 'installs-test-hook.ts', 'apps/web/app/composition/drive.ts')).toEqual([]);
  });
});
