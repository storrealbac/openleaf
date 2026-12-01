import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectOutcome, replaceText, status } from './helpers';

test.use({ locale: 'de-DE', viewport: { width: 1024, height: 768 } });

async function overflowing(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || el.offsetParent === null) continue;
      const style = getComputedStyle(el);
      if (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.textOverflow === 'ellipsis' || el.classList.contains('sr-only')) continue;
      if (el.closest('.cm-editor, [data-slot="pdf-viewer"], [data-slot="scroll-area"]')) continue;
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

const LOOP = String.raw`\documentclass{article}
\begin{document}
\def\a{\a}\a
\end{document}
`;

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
