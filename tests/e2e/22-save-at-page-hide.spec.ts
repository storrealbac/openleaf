// e2e 22: an edit made just before the page goes away is saved. The text is typed and
// the page reloaded (or the tab closed) at once, with no wait for the autosave delay:
// only the save started at page hide can keep it.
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
