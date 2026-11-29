// e2e 21: PDF.js runs in the browser only. The server build (used to
// prerender the public pages, and by the dev server) must not contain it: PDF.js
// prints "Please use the `legacy` build in Node.js environments" when it is evaluated
// there. Checks the build the end-to-end layer has just made.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const serverBuild = join(import.meta.dirname, '..', '..', 'apps', 'web', 'build', 'server', 'index.js');

test('the server build does not hold PDF.js', () => {
  const code = readFileSync(serverBuild, 'utf8');
  expect(code).not.toContain('Please use the `legacy` build');
  expect(code).not.toContain('GlobalWorkerOptions');
});

test('the browser still gets a working PDF viewer', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByLabel('Project name').fill('Viewer check');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.locator('[data-slot="pdf-page"]').first()).toBeVisible({ timeout: 120_000 });
});
