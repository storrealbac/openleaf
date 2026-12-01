import { expect, type Locator, type Page } from '@playwright/test';

export const completionList = (page: Page): Locator => page.locator('.cm-tooltip-autocomplete');

export const completionOption = (page: Page, text: string): Locator => completionList(page).locator('[role="option"]', { hasText: text });

export async function expectOffered(page: Page, text: string): Promise<Locator> {
  const option = completionOption(page, text);
  await expect(async () => {
    if ((await option.count()) === 0) {
      if ((await completionList(page).count()) > 0) await page.keyboard.press('Escape');
      await page.keyboard.press('Control+Space');
    }
    await expect(option).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return option;
}

export const lineWith = (page: Page, text: string): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text });

export async function clickLineStart(page: Page, text: string): Promise<void> {
  await lineWith(page, text).click({ position: { x: 1, y: 2 } });
}

export const settingsDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Editor settings' });

export async function openEditorSettings(page: Page): Promise<Locator> {
  await page.locator('[data-slot="editor-settings-open"]').click();
  const dialog = settingsDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function closeEditorSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(settingsDialog(page)).toBeHidden();
}

export async function chooseIn(page: Page, dialog: Locator, select: 'Key bindings' | 'Font size', option: string): Promise<void> {
  await dialog.getByRole('combobox', { name: select, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: select, exact: true })).toContainText(option);
}

export async function setSwitch(dialog: Locator, name: 'Wrap long lines' | 'Suggest labels, citations and files', on: boolean): Promise<void> {
  const toggle = dialog.getByRole('switch', { name, exact: true });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

export const vimMode = (page: Page): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-ol-modeLine-mode');

export const symbolsButton = (page: Page): Locator => page.locator('[data-slot="symbols-open"]');

export const symbolPalette = (page: Page): Locator => page.getByRole('region', { name: 'Symbols', exact: true });

export async function openSymbols(page: Page): Promise<Locator> {
  await symbolsButton(page).click();
  const palette = symbolPalette(page);
  await expect(palette).toBeVisible();
  await expect(symbolsButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(palette.getByRole('searchbox', { name: 'Search symbols' })).toBeFocused();
  return palette;
}

export async function fontSizeOf(page: Page, path: string): Promise<string> {
  return page.locator(`[data-editor-path="${path}"] .cm-content`).evaluate((el) => getComputedStyle(el).fontSize);
}
