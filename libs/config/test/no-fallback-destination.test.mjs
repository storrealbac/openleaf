// Proves openleaf/no-fallback-destination: a missing value is a ConfigError, not another address.
import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = 'openleaf/no-fallback-destination';

// The first call loads ESLint and the whole configuration; see boundaries.test.mjs.
describe('stand-in destinations', { timeout: 30_000 }, () => {
  it('fails on a loopback fallback anywhere in shipped code, and on any address standing in for a configuration value', async () => {
    for (const path of [
      'apps/web/app/config.ts',
      'apps/web/app/features/x/fixture.ts',
      'packages/application/src/fixture.ts',
      'libs/storage-gdrive/src/fixture.ts',
      'apps/relay-node/src/env.ts',
      'apps/relay/src/index.ts',
    ]) {
      const errors = await ruleErrors(RULE, 'fallback-destination.ts', path);
      expect(errors.map((e) => e.line), path).toEqual([3, 4, 5, 8, 9]);
      expect(errors[0]?.message, path).toContain('ConfigError');
    }
  });

  it("passes on an adapter's own service address, a parsing base, a named default and a ConfigError", async () => {
    for (const path of ['libs/storage-gdrive/src/fixture.ts', 'apps/web/app/config.ts', 'apps/relay-node/src/env.ts']) {
      expect(await ruleErrors(RULE, 'documented-default.ts', path), path).toEqual([]);
    }
  });

  it('passes in tests and tooling, which point at this machine on purpose', async () => {
    for (const path of ['apps/web/test/fixture.test.ts', 'tests/e2e/fixture.ts', 'infra/release/fixture.mjs', 'apps/web/vite.config.ts']) {
      expect(await ruleErrors(RULE, 'fallback-destination.ts', path), path).toEqual([]);
    }
  });
});
