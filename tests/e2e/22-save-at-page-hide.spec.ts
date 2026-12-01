import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, editor } from './helpers';

test('text typed right before a reload is there after it', async ({ page }) => {
  await createProject(page, 'Reload at once');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Hasty Herons');
  await page.reload();
  await expect(editor(page)).toContainText('\\documentclass');
  await expect(editor(page)).toContainText('Hasty Herons');
});

test('text typed right before the tab closes is there in a new tab', async ({ page, context }) => {
  await createProject(page, 'Close at once');
  const url = page.url();
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Closing Cormorants');
  await page.close({ runBeforeUnload: true });

  const next = await context.newPage();
  await next.goto(url);
  await expect(editor(next)).toContainText('\\documentclass');
  await expect(editor(next)).toContainText('Closing Cormorants');
});
