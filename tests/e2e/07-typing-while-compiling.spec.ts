import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, downloadPdf, expectOutcome, pdfText, status } from './helpers';

test('an older compile never replaces a newer one', async ({ page }) => {
  await createProject(page, 'Race test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('AAA ');
  await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'compiling', null, { polling: 'raf', timeout: 10_000 });
  await page.keyboard.type('BBB');
  await expectOutcome(page, 'ok');
  await expect
    .poll(async () => {
      const outcome = await status(page).getAttribute('data-outcome');
      return outcome === 'ok' ? pdfText(await downloadPdf(page)) : '';
    }, { timeout: 60_000 })
    .toContain('AAA BBB');
});
