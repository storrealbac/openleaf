// e2e 6: switch through the four languages: visible strings and <html lang> change.
import { expect, test } from '@playwright/test';

const PROJECTS_TITLE = { en: 'Projects', es: 'Proyectos', de: 'Projekte', fr: 'Projets' } as const;
const NAMES = { en: 'English', es: 'Español', de: 'Deutsch', fr: 'Français' } as const;
const LANGUAGE_LABEL = { en: 'Language', es: 'Idioma', de: 'Sprache', fr: 'Langue' } as const;
type Lang = keyof typeof NAMES;

test('the UI switches language on the projects page and on the public pages', async ({ page }, testInfo) => {
  await page.goto('/projects');
  let current: Lang = 'en';
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECTS_TITLE.en);
  for (const next of ['es', 'de', 'fr', 'en'] as const) {
    await page.getByRole('combobox', { name: LANGUAGE_LABEL[current] }).click();
    await page.getByRole('option', { name: NAMES[next] }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', next);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECTS_TITLE[next]);
    await page.screenshot({ path: testInfo.outputPath(`projects-${next}.png`) });
    current = next;
  }

  // Public pages: one URL per language, prerendered.
  for (const [path, lang] of [['/', 'en'], ['/es', 'es'], ['/de/privacy', 'de'], ['/fr', 'fr']] as const) {
    const response = await page.request.get(path);
    expect(await response.text()).toContain(`lang="${lang}"`);
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
  }
  await page.goto('/de');
  await page.getByRole('combobox', { name: 'Sprache' }).click();
  await page.getByRole('option', { name: 'Español' }).click();
  await expect(page).toHaveURL(/\/es$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
});

test('a language picked on a public page is the editor’s too, in a tab where the editor was open before', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECTS_TITLE.en);
  await page.getByRole('banner').getByRole('link', { name: 'Openleaf' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('combobox', { name: LANGUAGE_LABEL.en }).click();
  await page.getByRole('option', { name: NAMES.es }).click();
  await expect(page).toHaveURL(/\/es$/);
  await page.getByRole('navigation').getByRole('link', { name: PROJECTS_TITLE.es }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECTS_TITLE.es);
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
});

test('a language chosen in the editor is remembered past a reload', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('combobox', { name: LANGUAGE_LABEL.en }).click();
  await page.getByRole('option', { name: NAMES.de }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECTS_TITLE.de);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECTS_TITLE.de);
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});
