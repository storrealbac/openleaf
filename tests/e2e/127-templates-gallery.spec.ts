// e2e 127: the templates gallery, reached from "New project": every template's card
// shows its first page and opens its name step; a project made from the presentation
// template compiles and shows its title.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { expectOutcome, expectPdfText } from './helpers';

const root = join(import.meta.dirname, '..', '..');
const IDS = readdirSync(join(root, 'apps', 'web', 'templates'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
const EN = JSON.parse(readFileSync(join(root, 'libs', 'i18n', 'locales', 'en', 'projects.json'), 'utf8')) as {
  templates: { items: Record<string, { name: string }> };
};
const nameOf = (id: string): string => EN.templates.items[id]?.name ?? id;

test('every template card opens; a presentation from its template compiles with its title', async ({ page }, testInfo) => {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByRole('dialog', { name: 'New project', exact: true }).getByRole('button', { name: 'Start from a template instead', exact: true }).click();
  const gallery = page.locator('[data-slot="template-gallery"]');
  await expect(gallery.getByRole('heading', { name: 'Start from a template', exact: true })).toBeVisible();
  const cards = gallery.getByRole('list', { name: 'Templates', exact: true }).getByRole('listitem');
  await expect(cards).toHaveCount(IDS.length);

  for (const id of IDS) {
    const name = nameOf(id);
    const card = gallery.locator(`li[data-template="${id}"]`);
    // Its first page, loaded, with alt text that says what it is; the note that it is free of any condition.
    const image = card.getByRole('img', { name: `First page of the ${name} template`, exact: true });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0)).toBe(true);
    await expect(card).toContainText('dedicated to the public domain (CC0)');
    // Its button opens the name step, with the template's name to start from; Back returns to the cards.
    await card.getByRole('button', { name: `Use this template: ${name}`, exact: true }).click();
    const step = gallery.locator('[data-slot="template-name-step"]');
    await expect(step).toHaveAttribute('data-template', id);
    await expect(step.getByLabel('Project name', { exact: true })).toHaveValue(name);
    await step.getByRole('button', { name: 'Back to templates', exact: true }).click();
    await expect(cards).toHaveCount(IDS.length);
  }
  await page.screenshot({ path: testInfo.outputPath('gallery.png') });

  // A category narrows the cards.
  await gallery.getByRole('group', { name: 'Categories', exact: true }).getByRole('button', { name: 'Presentations', exact: true }).click();
  await expect(cards).toHaveCount(1);

  await gallery.locator('li[data-template="presentation"]').getByRole('button', { name: `Use this template: ${nameOf('presentation')}`, exact: true }).click();
  const step = gallery.locator('[data-slot="template-name-step"]');
  await step.getByLabel('Project name', { exact: true }).fill('Seabird talk');
  await step.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Seabird talk');
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'The Title of Your Talk');
});
