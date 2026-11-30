// Shared steps of e2e 138 and 139: the insert dialogs (apps/web/app/features/visual, M4h Task 8).
//
// The formatting toolbar ends with two buttons, "Insert figure" and "Insert table"; they are the
// first to fold into "More formatting" (a menu, where they are menu items of the same names), and
// at the usual window width they are folded. The command palette has "Insert figure…" and
// "Insert table…". Each opens a dialog named "Insert figure" or "Insert table" whose submit
// button is "Insert" (exact: the toolbar's buttons also start with "Insert"). Closed, the dialog
// gives the focus back to the text.
//
// The figure dialog: the project's images are radios named by their path; "Upload an image…"
// clicks a hidden file input (`data-testid="insert-figure-upload-input"`) that uploads into the
// folder field "Folder for uploads" (default `figures`); the width is a slider "Width" (25 to 100,
// step 5, default 80); "Caption (optional)" and "Label (optional)" are text fields (the label is
// suggested from the image's name as `fig:<name>`). The table dialog: a grid of buttons named
// "Rows: <r>, columns: <c>", the spin buttons "Rows" and "Columns", the switch "First row is a
// header" (on by default), the radios "No lines", "All lines" and "Booktabs rules (…)".
import { expect, type Locator, type Page } from '@playwright/test';
import { toolbar, toolButton } from './visual';

export type InsertKind = 'figure' | 'table';

const NAMES: Record<InsertKind, string> = { figure: 'Insert figure', table: 'Insert table' };

/** The open insert dialog. */
export const insertDialog = (page: Page, kind: InsertKind): Locator => page.getByRole('dialog', { name: NAMES[kind], exact: true });

/** Opens a dialog from the toolbar: its button when shown, else from "More formatting". Returns the dialog. */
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

/** Opens a dialog from the command palette (Ctrl/Cmd+K). Returns the dialog. */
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

/** The dialog's submit button. */
export const insertButton = (dialog: Locator): Locator => dialog.getByRole('button', { name: 'Insert', exact: true });
