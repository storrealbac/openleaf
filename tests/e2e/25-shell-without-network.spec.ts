// e2e 25: the app when a piece of it does not arrive. It never draws raw keys, a click never ends on the browser's error
// page or on a stack, and what is open stays open (formal review, shell-bootstrap cx1, cx3, cx8, cx9).
import { expect, test } from '@playwright/test';
import { createProject } from './helpers';

/** A string only the English projects catalog holds. */
const ENGLISH_PROJECTS = 'Projects are saved in this browser only.';

test('without the app’s texts the page says so, and "Try again" brings the app', async ({ page }) => {
  let blocked = true;
  await page.route('**/*.js', async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (blocked && body.includes(ENGLISH_PROJECTS)) await route.abort();
    else await route.fulfill({ response, body });
  });
  await page.goto('/projects');
  await expect(page.getByRole('alert')).toHaveText('The app’s texts could not be downloaded. Check your connection and try again.');
  blocked = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');
});

test('a language that cannot be loaded is not switched to, which is said; chosen again with the network back, it is', async ({ page, context }) => {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');
  const choose = async (): Promise<void> => {
    await page.getByRole('combobox', { name: 'Language' }).click();
    await page.getByRole('option', { name: 'Español' }).click();
  };
  await context.setOffline(true);
  await choose();
  await expect(page.getByText(/^Español could not be loaded\./)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await context.setOffline(false);
  await choose();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Proyectos');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
});

test('a project opened by its address: offline, "back to projects" shows the list', async ({ page, context }) => {
  await createProject(page, 'Offline way back');
  const address = page.url();
  // As in a tab that never had the projects page: nothing of it is in the HTTP cache.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.goto('about:blank');
  await page.goto(address);
  await expect(page.locator('[data-slot="compile-status"]')).toHaveAttribute('data-outcome', 'ok', { timeout: 120_000 });
  await page.waitForLoadState('networkidle');
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Back to projects' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('link', { name: 'Open Offline way back' })).toBeVisible();
});

test('a public page that does not arrive: a sentence and a way back, no "Application Error"', async ({ page, context }) => {
  // From the landing page, so that its code is in this document and only its data is asked for.
  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: 'Projects' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');
  await context.setOffline(true);
  await page.getByRole('banner').getByRole('link', { name: 'Openleaf' }).click();
  await expect(page.getByRole('alert')).toContainText('this page cannot be shown');
  await expect(page.getByText('Application Error')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Projects' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');
});
