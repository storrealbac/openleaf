// e2e 20: German, the longest UI language, on a 1024 px wide window: the workspace
// fits, with nothing pushed out of view or cut off, also while a compile runs (the status
// is at its longest and Stop is in the bar) and once it was stopped. The project list: e2e 128.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectOutcome, replaceText, status } from './helpers';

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

/** TeX never ends on it, so the compile runs for as long as the bar is measured. */
const LOOP = String.raw`\documentclass{article}
\begin{document}
\def\a{\a}\a
\end{document}
`;

/** Nothing in the top bar is cut off, and each of its controls is inside the window. */
async function barFits(page: Page): Promise<void> {
  const bar = page.getByRole('banner', { name: 'Projekt-Werkzeugleiste' });
  expect(await overflowing(bar)).toEqual([]);
  const right = await bar.evaluate((root) => Math.max(...[...root.querySelectorAll('button, a, [role="combobox"]')].map((el) => el.getBoundingClientRect().right)));
  expect(right).toBeLessThanOrEqual(1024);
  await noPageScroll(page);
}

test('the workspace fits 1024 px in German', async ({ page }, testInfo) => {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projekte');
  await page.getByRole('button', { name: 'Neues Projekt' }).first().click();
  await page.getByLabel('Projektname').fill('Eine ziemlich lange Projektbezeichnung für die Dissertation');
  await page.getByRole('button', { name: 'Projekt erstellen' }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');

  await page.screenshot({ path: testInfo.outputPath('workspace-de-1024.png') });
  await barFits(page);
  expect(await overflowing(page.locator('[data-slot="compile-log"]'))).toEqual([]);

  await replaceText(page, LOOP);
  const stop = page.getByRole('button', { name: 'Kompilieren anhalten' });
  await expect(stop).toBeVisible();
  await expect(status(page)).toHaveText(/^Wird kompiliert \(Durchlauf 1\)/);
  await page.screenshot({ path: testInfo.outputPath('workspace-de-1024-compiling.png') });
  await barFits(page);

  await stop.click();
  await expect(status(page)).toHaveText('Kompilieren angehalten');
  await barFits(page);
});
