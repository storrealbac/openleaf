// Proves openleaf/config-read-once: configuration is read in one place and passed down.
import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = 'openleaf/config-read-once';

// The first call loads ESLint and the whole configuration; see boundaries.test.mjs.
describe('where configuration is read', { timeout: 30_000 }, () => {
  it('fails when a feature, the composition, the core, an adapter or a relay module reads the environment', async () => {
    for (const [path, readIn] of [
      ['apps/web/app/features/spelling/fixture.ts', 'apps/web/app/config.ts'],
      ['apps/web/app/composition/fixture.ts', 'apps/web/app/config.ts'],
      ['packages/application/src/fixture.ts', 'apps/web/app/config.ts'],
      ['libs/storage-gdrive/src/fixture.ts', 'apps/web/app/config.ts'],
      ['apps/relay-node/src/relay.ts', 'apps/relay-node/src/main.ts'],
    ]) {
      const errors = await ruleErrors(RULE, 'reads-build-env.ts', path);
      expect(errors.map((e) => e.line), path).toEqual([3, 4, 5, 6]);
      expect(errors[0]?.message, path).toContain(readIn);
      expect(errors[0]?.message, path).toContain('pass the value down');
    }
  });

  it('passes in the one reader of each program, in tests and tooling, and on values taken as options', async () => {
    for (const path of [
      'apps/web/app/config.ts',
      'apps/relay-node/src/main.ts',
      'libs/testing/src/layers.ts',
      'apps/web/vite.config.ts',
      'apps/web/test/fixture.test.ts',
      'infra/release/fixture.mjs',
    ]) {
      expect(await ruleErrors(RULE, 'reads-build-env.ts', path), path).toEqual([]);
    }
    expect(await ruleErrors(RULE, 'takes-config-option.ts', 'apps/web/app/features/spelling/fixture.ts')).toEqual([]);
  });
});
