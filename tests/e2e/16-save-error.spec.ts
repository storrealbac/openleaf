// e2e 16: when the browser refuses to save because its storage is full, the top bar
// says "Not saved" and why; the next successful save clears it.
//
// The fault is injected at the IndexedDB boundary: while `window.__storageFull` is
// set, IDBObjectStore.put throws the QuotaExceededError a full browser raises. The
// real storage adapter, session and indicator handle it; nothing in the app is faked.
import { expect, test } from '@playwright/test';
import { createProject, editor, expectOutcome } from './helpers';

declare global {
  interface Window {
    __storageFull?: boolean;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (window.__storageFull) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
});

test('a full storage shows "Not saved" with the reason, and a later save clears it', async ({ page }, testInfo) => {
  await createProject(page, 'Full disk');
  const indicator = page.locator('[data-slot="save-state"]');
  await expect(indicator).toHaveAttribute('data-status', 'saved');

  await page.evaluate(() => {
    window.__storageFull = true;
  });
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('% typed while the disk is full\n');
  await expect(indicator).toHaveAttribute('data-status', 'error');
  const reason = 'The browser has no space left for this site. Delete a project or free up disk space, then try again.';
  // Said to screen readers with the status, shown in a tooltip on hover.
  await expect(page.getByRole('status').filter({ has: indicator })).toHaveText(`Not saved${reason}`);
  await indicator.hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(reason);
  await page.screenshot({ path: testInfo.outputPath('not-saved.png') });

  // Space again: the next change saves, and the error clears.
  await page.evaluate(() => {
    window.__storageFull = false;
  });
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('% typed after space was freed\n');
  await expect(indicator).toHaveAttribute('data-status', 'saved');
  await expect(indicator).toHaveText('Saved in this browser');

  // Both edits were saved.
  await page.reload();
  await expectOutcome(page, 'ok');
  await expect(editor(page)).toContainText('% typed while the disk is full');
  await expect(editor(page)).toContainText('% typed after space was freed');
});
