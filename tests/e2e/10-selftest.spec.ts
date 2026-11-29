// e2e 10: /selftest: every check that applies to M1 passes; relay and Google show "not configured".
import { expect, test } from '@playwright/test';
import { COMPILE_TIMEOUT } from './helpers';

test('the browser self-test passes', async ({ page }, testInfo) => {
  await page.goto('/selftest');
  await page.getByRole('button', { name: 'Run the checks' }).click();
  await expect(page.locator('p[data-failed]')).toHaveText('Every check passed.', { timeout: COMPILE_TIMEOUT });
  for (const id of ['webassembly', 'storage', 'crypto', 'packageServer', 'engineDownload', 'compile']) {
    await expect(page.locator(`tr[data-check="${id}"]`)).toHaveAttribute('data-status', 'pass');
  }
  for (const id of ['relay', 'google']) {
    const row = page.locator(`tr[data-check="${id}"]`);
    await expect(row).toHaveAttribute('data-status', 'notConfigured');
    await expect(row).toContainText('Not configured');
  }
  await page.screenshot({ path: testInfo.outputPath('selftest.png'), fullPage: true });
});
