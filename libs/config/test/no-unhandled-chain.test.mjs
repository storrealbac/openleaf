// Proves openleaf/no-unhandled-chain: a discarded `.then`/`.finally` chain must handle its rejection.
import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = 'openleaf/no-unhandled-chain';

// The first call loads ESLint and the whole configuration; see boundaries.test.mjs.
describe('discarded promise chains', { timeout: 30_000 }, () => {
  it('fails on a void or statement-level chain with no rejection handler', async () => {
    for (const path of ['apps/web/app/features/x/fixture.ts', 'packages/application/src/fixture.ts', 'libs/i18n/src/fixture.ts']) {
      const errors = await ruleErrors(RULE, 'unhandled-chain.ts', path);
      expect(errors.map((e) => e.line), path).toEqual([6, 7, 8]);
      expect(errors[0]?.message).toContain('.catch(');
    }
  });

  it('passes on chains that handle the rejection or are kept', async () => {
    const errors = await ruleErrors(RULE, 'handled-chain.ts', 'apps/web/app/features/x/fixture.ts');
    expect(errors).toEqual([]);
  });

  it('passes in tests', async () => {
    const errors = await ruleErrors(RULE, 'unhandled-chain.ts', 'apps/web/app/features/x/fixture.test.ts');
    expect(errors).toEqual([]);
  });
});
