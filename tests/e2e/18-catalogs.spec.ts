// e2e 18: the app's pages download the catalogs of the active language only; the
// public pages bring theirs in the prerendered page, so their JavaScript holds none.
// Client-side navigation between public pages in two languages shows the new language's text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const LOCALES = join(import.meta.dirname, '..', '..', 'libs', 'i18n', 'locales');
type Lang = 'en' | 'es' | 'de' | 'fr';

/** A catalog string, read from the catalogs themselves. */
function text(lang: Lang, namespace: string, key: string): string {
  let node: unknown = JSON.parse(readFileSync(join(LOCALES, lang, `${namespace}.json`), 'utf8'));
  for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
  if (typeof node !== 'string') throw new Error(`no string at ${lang}/${namespace}:${key}`);
  return node;
}

/** Every JavaScript file the page downloads, concatenated (collected while `run` runs). */
async function scriptsDuring(page: Page, run: () => Promise<void>): Promise<string> {
  const bodies: Promise<string>[] = [];
  const onResponse = (response: { url(): string; text(): Promise<string> }) => {
    if (/\.js(\?|$)/.test(response.url())) bodies.push(response.text().catch(() => ''));
  };
  page.on('response', onResponse);
  await run();
  await page.waitForLoadState('networkidle');
  page.off('response', onResponse);
  return (await Promise.all(bodies)).join('\n');
}

test.use({ locale: 'de-DE' });

test('the projects page downloads German catalogs and no other language', async ({ page }) => {
  const scripts = await scriptsDuring(page, async () => {
    await page.goto('/projects');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(text('de', 'projects', 'title'));
  });
  // A string of each language's projects, files and editor catalogs.
  for (const [namespace, key] of [['projects', 'storageNote'], ['files', 'delete.fileBody'], ['editor', 'palette.placeholder']] as const) {
    expect(scripts, `de ${namespace}:${key}`).toContain(JSON.stringify(text('de', namespace, key)).slice(1, -1));
    for (const other of ['en', 'es', 'fr'] as const) {
      expect(scripts, `${other} ${namespace}:${key}`).not.toContain(JSON.stringify(text(other, namespace, key)).slice(1, -1));
    }
  }
});

test('a public page carries no catalog in its JavaScript, and switching language shows the new text', async ({ page }) => {
  const scripts = await scriptsDuring(page, async () => {
    await page.goto('/fr');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(text('fr', 'landing', 'hero.title'));
  });
  for (const lang of ['en', 'es', 'de', 'fr'] as const) {
    expect(scripts, lang).not.toContain(JSON.stringify(text(lang, 'landing', 'hero.subtitle')).slice(1, -1).slice(0, 40));
  }

  // Client-side navigation to /de fetches that page's data, in German.
  await page.getByRole('combobox', { name: text('fr', 'common', 'language.label') }).click();
  await page.getByRole('option', { name: 'Deutsch' }).click();
  await expect(page).toHaveURL(/\/de$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(text('de', 'landing', 'hero.title'));
  await page.getByRole('link', { name: text('de', 'common', 'nav.privacy') }).first().click();
  await expect(page).toHaveURL(/\/de\/privacy$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(text('de', 'privacy', 'title'));
  await expect(page).toHaveTitle(text('de', 'privacy', 'meta.title').replace('$t(common:appName)', text('de', 'common', 'appName')));
});
