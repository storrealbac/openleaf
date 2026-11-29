// Placeholder from Task 1: the built app loads and renders the UI kit.
// Task 10 replaces it with the M1 end-to-end tests.
import { expect, test } from '@playwright/test';

test('the prerendered landing page shows a button from @lib/ui', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('A LaTeX editor that runs in your browser');
  await expect(page.getByRole('button', { name: 'Get started' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('home.png'), fullPage: true });
});

test('an unknown path gets the SPA fallback page', async ({ request }) => {
  const response = await request.get('/p/some-project-id');
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain('<html');
});
