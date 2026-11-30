// Shared steps of e2e 100 to 105: editor aids (apps/web/app/features/editor-aids).
//
// Completion: the editor's list is `.cm-tooltip-autocomplete`, its options
// `[role="option"]` with the key and its detail as text. It reads the project's index
// when it opens, so a list opened before the index caught up (its 300 ms pause) is
// closed and opened again with Ctrl+Space until the option is there.
//
// The editor settings are a dialog opened by the control above the editor
// (`[data-slot="editor-settings-open"]`, "Editor settings"); key bindings and font size
// are selects (comboboxes), wrapping and completion switches. The symbol palette is a
// region named "Symbols" below the editor, toggled by `[data-slot="symbols-open"]`;
// its search field is "Search symbols" and each symbol an option named "<name>, <command>".
import { expect, type Locator, type Page } from '@playwright/test';

/** The editor's completion list. */
export const completionList = (page: Page): Locator => page.locator('.cm-tooltip-autocomplete');

/** An option of the open list, by text it holds (its key, and its detail). */
export const completionOption = (page: Page, text: string): Locator => completionList(page).locator('[role="option"]', { hasText: text });

/** Waits until the open list (opened by typing) offers `text`, reopening it with Ctrl+Space while it does not. */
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

/** The visible editor's line holding `text`. */
export const lineWith = (page: Page, text: string): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text });

/** Clicks the very start of the visible editor's line holding `text` (a click mid-line lands elsewhere on a wrapped line). */
export async function clickLineStart(page: Page, text: string): Promise<void> {
  await lineWith(page, text).click({ position: { x: 1, y: 2 } });
}

/** The editor settings dialog. */
export const settingsDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Editor settings' });

/** Opens the editor settings from the control above the editor. */
export async function openEditorSettings(page: Page): Promise<Locator> {
  await page.locator('[data-slot="editor-settings-open"]').click();
  const dialog = settingsDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Closes the editor settings with Escape. */
export async function closeEditorSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(settingsDialog(page)).toBeHidden();
}

/** Picks `option` in one of the dialog's selects. */
export async function chooseIn(page: Page, dialog: Locator, select: 'Key bindings' | 'Font size', option: string): Promise<void> {
  await dialog.getByRole('combobox', { name: select, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  // The trigger's text also holds the glyph of its arrow, which is not shown.
  await expect(dialog.getByRole('combobox', { name: select, exact: true })).toContainText(option);
}

/** Sets one of the dialog's switches. */
export async function setSwitch(dialog: Locator, name: 'Wrap long lines' | 'Suggest labels, citations and files', on: boolean): Promise<void> {
  const toggle = dialog.getByRole('switch', { name, exact: true });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

/** Vim's mode line in the visible editor ("Normal mode", "Insert mode"). */
export const vimMode = (page: Page): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-ol-modeLine-mode');

/** The control above the editor that shows and hides the symbol palette. */
export const symbolsButton = (page: Page): Locator => page.locator('[data-slot="symbols-open"]');

/** The symbol palette below the editor. */
export const symbolPalette = (page: Page): Locator => page.getByRole('region', { name: 'Symbols', exact: true });

/** Opens the symbol palette; its search field has the focus. */
export async function openSymbols(page: Page): Promise<Locator> {
  await symbolsButton(page).click();
  const palette = symbolPalette(page);
  await expect(palette).toBeVisible();
  await expect(symbolsButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(palette.getByRole('searchbox', { name: 'Search symbols' })).toBeFocused();
  return palette;
}

/** The computed font size of a mounted editor's text (hidden or not). */
export async function fontSizeOf(page: Page, path: string): Promise<string> {
  return page.locator(`[data-editor-path="${path}"] .cm-content`).evaluate((el) => getComputedStyle(el).fontSize);
}
