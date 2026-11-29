// e2e 7: type AAA, then BBB while that compile runs: the final PDF contains BBB.
import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, downloadPdf, expectOutcome, pdfText, status } from './helpers';

test('an older compile never replaces a newer one', async ({ page }) => {
  await createProject(page, 'Race test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('AAA ');
  // A compile lasts a fraction of a second: check every frame.
  await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'compiling', null, { polling: 'raf', timeout: 10_000 });
  await page.keyboard.type('BBB');
  await expectOutcome(page, 'ok');
  // Let any follow-up compile for BBB start and finish.
  await expect
    .poll(async () => {
      const outcome = await status(page).getAttribute('data-outcome');
      return outcome === 'ok' ? pdfText(await downloadPdf(page)) : '';
    }, { timeout: 60_000 })
    .toContain('AAA BBB');
});
