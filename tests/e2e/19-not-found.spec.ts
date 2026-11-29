// e2e 19: an unknown path is answered with status 404 and the app's own "not found"
// page (build/client/404.html, which the static host serves for any missing file),
// in the visitor's language, with a way back to the projects.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test('an unknown path shows the in-app not-found page with status 404', async ({ page }) => {
  const response = await page.goto('/no/such/page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page does not exist.');
  await expect(page.getByText('Check the address, or go back to your projects.')).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Projects' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');
});

test.describe('in French', () => {
  test.use({ locale: 'fr-FR' });

  test('the not-found page speaks the browser language', async ({ page }) => {
    await page.goto('/projets-introuvables');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cette page n’existe pas.');
    await expect(page).toHaveTitle(/Cette page n’existe pas/);
  });
});

test('the build writes the 404.html the static host serves', () => {
  const html = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'build', 'client', '404.html'), 'utf8');
  expect(html).toContain('<script');
});
