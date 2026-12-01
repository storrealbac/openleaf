import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const serverBuild = join(import.meta.dirname, '..', '..', 'apps', 'web', 'build', 'server', 'index.js');

test('the server build does not hold PDF.js', () => {
  const code = readFileSync(serverBuild, 'utf8');
  expect(code).not.toContain('Please use the `legacy` build');
  expect(code).not.toContain('GlobalWorkerOptions');
});
