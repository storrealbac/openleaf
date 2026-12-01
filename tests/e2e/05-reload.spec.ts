import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, expectOutcome, expectPdfText, status } from './helpers';

test('a project survives a reload and recompiles without one-at-a-time downloads', async ({ page }) => {
  await createProject(page, 'Reload test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('\\section{Persistent Pelicans}\n');
  await expectPdfText(page, 'Persistent Pelicans');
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
