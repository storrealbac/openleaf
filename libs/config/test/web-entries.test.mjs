// Proves which files of apps/web/app may import the browser-only and bundle-heavy entries.
import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = '@typescript-eslint/no-restricted-imports';

// The first call loads ESLint and the whole configuration; see boundaries.test.mjs.
describe('browser-only and bundle-heavy entries in apps/web', { timeout: 30_000 }, () => {
  it('fails when a feature, a route or the composition imports the PDF viewer for a value', async () => {
    for (const path of [
      'apps/web/app/features/workspace/fixture.tsx',
      'apps/web/app/routes/fixture.tsx',
      'apps/web/app/composition/fixture.ts',
    ]) {
      const errors = await ruleErrors(RULE, 'web-imports-pdf-viewer.tsx', path);
      expect(errors, path).toHaveLength(1);
      expect(errors[0]?.message).toContain('pdf-viewer.client.ts');
    }
  });

  it('passes on a type-only import of the PDF viewer, and on the value import in pdf-viewer.client.ts', async () => {
    expect(await ruleErrors(RULE, 'web-imports-pdf-viewer-type.tsx', 'apps/web/app/lazy/fixture.tsx')).toEqual([]);
    expect(
      await ruleErrors(RULE, 'web-imports-pdf-viewer.tsx', 'apps/web/app/features/workspace/pdf-viewer.client.ts'),
    ).toEqual([]);
  });

  it('fails when a public page imports every catalog, and passes in the public layout', async () => {
    const page = await ruleErrors(RULE, 'web-imports-bundled-catalogs.tsx', 'apps/web/app/routes/landing.tsx');
    expect(page).toHaveLength(1);
    expect(page[0]?.message).toContain('@lib/i18n');
    expect(await ruleErrors(RULE, 'web-imports-bundled-catalogs.tsx', 'apps/web/app/routes/public-layout.tsx')).toEqual([]);
  });
});
