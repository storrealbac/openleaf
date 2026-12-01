// e2e 128: with the keyboard only, select a row, tag it and archive it (the focus
// lands on the list's heading when the row leaves). And the dashboard in German, the
// longest UI language, at 1024 px: nothing pushed out of view or cut off but names
// cut with an ellipsis.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { text } from './actions';
import { SMALL_MAIN, createTag, importProject, listEntry, listHeading, rowNames, selectionBar, tabTo } from './dashboard';
import { projectRow } from './drive';
import { writeZip } from './zip';

test.describe('keyboard', () => {
  test('select a row, tag it and archive it with the keyboard only', async ({ page }, testInfo) => {
    // Setup with the mouse: two projects and a tag.
    await page.goto('/projects');
    await importProject(page, 'Storm petrels');
    await importProject(page, 'Shearwaters');
    await createTag(page, 'Fieldwork');

    // From the search box on, keys only.
    await page.getByRole('searchbox', { name: 'Search projects', exact: true }).focus();
    const checkbox = page.getByRole('checkbox', { name: 'Select Storm petrels', exact: true });
    await tabTo(page, checkbox);
    await page.keyboard.press('Space');
    await expect(checkbox).toBeChecked();
    // The count is announced once, in a status region.
    await expect(page.locator('[data-slot="selection-announcement"]')).toHaveText('1 selected');

    // The bar is above the table: back with Shift+Tab to Tags, open it, tick the tag.
    const tags = selectionBar(page).getByRole('button', { name: 'Tags', exact: true });
    await tabTo(page, tags, { back: true });
    await page.keyboard.press('Enter');
    const item = page.getByRole('menuitemcheckbox', { name: 'Fieldwork' });
    await expect(item).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(projectRow(page, 'Storm petrels').locator('[data-slot="row-tags"]')).toContainText('Fieldwork');
    await page.keyboard.press('Escape');
    await expect(item).toHaveCount(0);
    await expect(tags).toBeFocused();

    // Archive: the row leaves the list, the focus goes to the list's heading.
    const archive = selectionBar(page).getByRole('button', { name: 'Archive', exact: true });
    await tabTo(page, archive, { back: true });
    await page.keyboard.press('Enter');
    await expect.poll(async () => rowNames(page)).toEqual(['Shearwaters']);
    await expect(listHeading(page)).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('keyboard-archived.png') });

    // In the archive, with its tag.
    await tabTo(page, listEntry(page, 'archived'), { back: true });
    await page.keyboard.press('Enter');
    await expect.poll(async () => rowNames(page)).toEqual(['Storm petrels']);
    await expect(projectRow(page, 'Storm petrels').locator('[data-slot="row-tags"]')).toContainText('Fieldwork');
  });
});

test.describe('German at 1024 px', () => {
  test.use({ locale: 'de-DE', viewport: { width: 1024, height: 768 } });

  /** Elements inside `scope` whose text is wider than their box (as e2e 20 checks). */
  async function overflowing(scope: Locator): Promise<string[]> {
    return scope.evaluate((root) => {
      const out: string[] = [];
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if (!(el instanceof HTMLElement) || el.offsetParent === null) continue;
        const style = getComputedStyle(el);
        if (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.textOverflow === 'ellipsis' || el.classList.contains('sr-only')) continue;
        const holdsText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
        if (el !== root && !holdsText) continue;
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth}>${el.clientWidth}`);
      }
      return out;
    });
  }

  async function noPageScroll(page: Page): Promise<void> {
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(scroll).toBeLessThanOrEqual(client);
  }

  test('the dashboard fits 1024 px in German, with a selection', async ({ page }, testInfo) => {
    await page.goto('/projects');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projekte');
    await importDe(page, 'Eine ziemlich lange Projektbezeichnung für die Dissertation über Seevögel und ihre Brutplätze');
    await importDe(page, 'Kurz');
    await sideNewTag(page, 'Bewerbungen und Anträge 2026');

    await noPageScroll(page);
    expect(await overflowing(page.locator('header').first())).toEqual([]);
    expect(await overflowing(page.getByRole('main'))).toEqual([]);

    // With every row selected: the bar of actions fits too.
    await page.getByRole('checkbox', { name: 'Alle angezeigten Projekte auswählen', exact: true }).check();
    await expect(page.getByRole('group', { name: 'Aktionen für die ausgewählten Projekte', exact: true })).toContainText('2 ausgewählt');
    await noPageScroll(page);
    expect(await overflowing(page.getByRole('main'))).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('dashboard-de-1024.png') });
  });

  /** importProject's steps, with the German row name ("<name> auswählen"). */
  async function importDe(page: Page, name: string): Promise<void> {
    const zip = writeZip([
      { path: 'main.tex', bytes: text(SMALL_MAIN) },
      { path: '.DS_Store', bytes: new Uint8Array([0, 0, 0, 1]) },
    ]);
    await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: zip });
    const report = page.getByRole('dialog');
    await expect(report).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(report).toBeHidden();
    await expect(page.getByRole('checkbox', { name: `${name} auswählen`, exact: true })).toBeVisible();
  }

  /** "Neuer Tag" in German. */
  async function sideNewTag(page: Page, name: string): Promise<void> {
    await page.getByRole('navigation', { name: 'Projektlisten', exact: true }).getByRole('button', { name: 'Neuer Tag', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Neuer Tag', exact: true });
    await dialog.getByLabel('Name des Tags', { exact: true }).fill(name);
    await dialog.getByRole('button', { name: 'Tag erstellen', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
});
