// Proves that a test deletes IndexedDB databases only through its package's test/databases.ts.
import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = 'no-restricted-properties';

// The first call loads ESLint and the whole configuration; see boundaries.test.mjs.
describe('IndexedDB cleanup in tests', { timeout: 30_000 }, () => {
  it('fails when a test deletes a database itself', async () => {
    for (const path of ['libs/storage-local/test/fixture.test.ts', 'apps/web/test/fixture.test.ts', 'libs/crypto-web/test/helper.ts']) {
      const errors = await ruleErrors(RULE, 'test-deletes-database.ts', path);
      expect(errors, path).toHaveLength(1);
      expect(errors[0]?.message).toContain('databases.ts');
    }
  });

  it('passes in the helper, and on a test that opens a database', async () => {
    expect(await ruleErrors(RULE, 'test-deletes-database.ts', 'libs/storage-local/test/databases.ts')).toEqual([]);
    expect(await ruleErrors(RULE, 'test-opens-database.ts', 'libs/storage-local/test/fixture.test.ts')).toEqual([]);
  });
});
