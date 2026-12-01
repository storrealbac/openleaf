import { expect, type Locator, type Page } from '@playwright/test';

export const modeSwitch = (page: Page): Locator => page.getByRole('radiogroup', { name: 'Editing mode', exact: true });

export const modeRadio = (page: Page, mode: 'Code' | 'Visual'): Locator => modeSwitch(page).getByRole('radio', { name: mode, exact: true });

export async function chooseMode(page: Page, mode: 'Code' | 'Visual'): Promise<void> {
  await modeRadio(page, mode).click();
  await expect(modeRadio(page, mode)).toHaveAttribute('aria-checked', 'true');
  const editorRoot = page.locator('[data-editor-path]:not([hidden]) .cm-editor');
  if (mode === 'Visual') await expect(editorRoot).toHaveClass(/cm-ol-visualMode/);
  else await expect(editorRoot).not.toHaveClass(/cm-ol-visualMode/);
}

export const editorRoot = (page: Page): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-editor');

export const drawn = (page: Page, cls: string): Locator => page.locator(`[data-editor-path]:not([hidden]) .${cls}`);

export const toolbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Formatting', exact: true });

export const toolButton = (page: Page, name: string): Locator => toolbar(page).getByRole('button', { name, exact: true });

export const styleSelect = (page: Page): Locator => toolbar(page).getByRole('combobox', { name: 'Text style', exact: true });

export const typesetFormulas = (page: Page): Locator =>
  page.locator('[data-editor-path]:not([hidden]) .cm-ol-visual-math:not(.cm-ol-visual-mathPending) [role="math"]:not([data-math-pending]):not([data-math-failed])');

export const MATH_REQUEST = /\/assets\/(math-engine-[^/]*\.js|mjx-ncm[^/]*\.woff2)(\?|$)/;

export function mathRequests(page: Page): { urls(): readonly string[] } {
  const seen: string[] = [];
  page.on('request', (req) => {
    if (MATH_REQUEST.test(req.url())) seen.push(req.url());
  });
  return { urls: () => [...seen] };
}

export async function keyboardToToolbar(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Tab');
  await expect(toolbar(page).locator(':focus')).toHaveCount(1);
}
