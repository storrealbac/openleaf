// e2e 20: German, the longest UI language, on a 1024 px wide window: the project
// list and the workspace fit, with nothing pushed out of view or cut off.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectOutcome } from './helpers';

test.use({ locale: 'de-DE', viewport: { width: 1024, height: 768 } });

/** Elements inside `scope` whose content is wider than their box (cut off or scrolling). */
async function overflowing(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || el.offsetParent === null) continue;
      // Ignore what is meant to scroll (the editor, the PDF, lists) and screen-reader-only text.
      const style = getComputedStyle(el);
      // A name cut with an ellipsis is a choice, not an overflow.
      if (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.textOverflow === 'ellipsis' || el.classList.contains('sr-only')) continue;
      if (el.closest('.cm-editor, [data-slot="pdf-viewer"], [data-slot="scroll-area"]')) continue;
      // The scope itself (its content pushed out of view), and every element holding text
      // (text cut off). Not empty boxes such as a switch's hidden input.
      const holdsText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
      if (el !== root && !holdsText) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth}>${el.clientWidth}`);
      }
    }
    return out;
  });
}

async function noPageScroll(page: Page): Promise<void> {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll).toBeLessThanOrEqual(client);
}

test('the project list and the workspace fit 1024 px in German', async ({ page }, testInfo) => {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projekte');
  await page.getByRole('button', { name: 'Neues Projekt' }).first().click();
  await page.getByLabel('Projektname').fill('Eine ziemlich lange Projektbezeichnung für die Dissertation');
  await page.getByRole('button', { name: 'Projekt erstellen' }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');

  await noPageScroll(page);
  await page.screenshot({ path: testInfo.outputPath('workspace-de-1024.png') });
  expect(await overflowing(page.getByRole('banner', { name: 'Projekt-Werkzeugleiste' }))).toEqual([]);
  expect(await overflowing(page.locator('[data-slot="compile-log"]'))).toEqual([]);

  await page.goto('/projects');
  await expect(page.getByRole('link', { name: /Eine ziemlich lange/ })).toBeVisible();
  await noPageScroll(page);
  await page.screenshot({ path: testInfo.outputPath('projects-de-1024.png') });
  expect(await overflowing(page.locator('header').first())).toEqual([]);
  expect(await overflowing(page.getByRole('main'))).toEqual([]);
});
