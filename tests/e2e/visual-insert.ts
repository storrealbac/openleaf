import { expect, type Locator, type Page } from '@playwright/test';
import { toolbar, toolButton } from './visual';

export type InsertKind = 'figure' | 'table';

const NAMES: Record<InsertKind, string> = { figure: 'Insert figure', table: 'Insert table' };

export const insertDialog = (page: Page, kind: InsertKind): Locator => page.getByRole('dialog', { name: NAMES[kind], exact: true });

export async function openInsertFromToolbar(page: Page, kind: InsertKind): Promise<Locator> {
  const button = toolButton(page, NAMES[kind]);
  if ((await button.count()) > 0) {
    await button.click();
  } else {
    await toolbar(page).getByRole('button', { name: 'More formatting', exact: true }).click();
    const item = page.getByRole('menuitem', { name: NAMES[kind], exact: true });
    await expect(item).toBeVisible();
    await item.click();
  }
  const dialog = insertDialog(page, kind);
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function openInsertFromPalette(page: Page, kind: InsertKind): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await page.keyboard.type(NAMES[kind]);
  const option = palette.getByRole('option', { name: `${NAMES[kind]}…`, exact: true });
  await expect(option).toBeVisible();
  await option.click();
  await expect(palette).toBeHidden();
  const dialog = insertDialog(page, kind);
  await expect(dialog).toBeVisible();
  return dialog;
}

export const insertButton = (dialog: Locator): Locator => dialog.getByRole('button', { name: 'Insert', exact: true });
