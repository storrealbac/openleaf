// e2e 5: reload: the project is still there, and its first compile reports treeFetches === 0
// (the TeX Live files come from the browser's cache and the project's prefetch list).
import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, expectOutcome, expectPdfText, status } from './helpers';

test('a project survives a reload and recompiles without one-at-a-time downloads', async ({ page }) => {
  await createProject(page, 'Reload test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('\\section{Persistent Pelicans}\n');
  await expectPdfText(page, 'Persistent Pelicans');
  // The compile result (aux files, prefetch list) and the text are saved after a debounce.
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
  await page.waitForTimeout(1500);
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');

  await page.reload();
  await expectOutcome(page, 'ok');
  await expect(status(page)).toHaveAttribute('data-tree-fetches', '0');
  await expectPdfText(page, 'Persistent Pelicans');

  await page.goto('/projects');
  await expect(page.getByRole('link', { name: 'Open Reload test' })).toBeVisible();
});
