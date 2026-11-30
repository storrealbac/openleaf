// Shared steps of e2e 60 to 67: the project history (apps/web/app/features/history).
//
// Automatic versions come at most every 10 minutes of editing (and when a project
// closes), so the specs make their versions through the screen ("Name the current
// state") and find them by name. A version item carries its id and its stored name
// (`data-version-id`, `data-label`; the stored name of a restore's copy is the
// English "Before restore" in every language).
import { expect, type Locator, type Page } from '@playwright/test';

/** The history view (a region named by its heading). */
export const historyView = (page: Page): Locator => page.getByRole('region', { name: 'History', exact: true });

/** The top bar's History control. */
export const historyButton = (page: Page): Locator =>
  page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'History', exact: true });

/** Opens the history from the top bar; the list takes the focus. */
export async function openHistory(page: Page): Promise<Locator> {
  await historyButton(page).click();
  const view = historyView(page);
  await expect(view).toBeVisible();
  await expect(historyButton(page)).toHaveAttribute('aria-pressed', 'true');
  return view;
}

/** Back to the editor and the PDF; the focus returns to the History control. */
export async function closeHistory(page: Page): Promise<void> {
  await historyView(page).getByRole('button', { name: 'Back to the editor', exact: true }).click();
  await expect(historyView(page)).toHaveCount(0);
  await expect(historyButton(page)).toBeFocused();
}

/** Every version item of the list, newest first (the first 50). */
export const versionItems = (view: Locator): Locator => view.locator('[data-slot="history-version"]');

/** The named version items, newest first. */
export const namedItems = (view: Locator): Locator => view.locator('[data-slot="history-version"][data-label]');

/** The item of the version with this stored name (exactly one expected). */
export const versionNamed = (view: Locator, name: string): Locator => view.locator(`[data-slot="history-version"][data-label="${name}"]`);

/** The item of the version with this id. */
export const versionWithId = (view: Locator, id: string): Locator => view.locator(`[data-slot="history-version"][data-version-id="${id}"]`);

/** Names the current state through the dialog and waits for the new version at the top of the list. */
export async function nameCurrentState(page: Page, name: string): Promise<void> {
  const view = historyView(page);
  const before = await namedItems(view).count();
  await view.getByRole('button', { name: 'Name the current state', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Name the current state', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(namedItems(view)).toHaveCount(before + 1);
  await expect(namedItems(view).first()).toHaveAttribute('data-label', name);
}

/** Opens the history, names the current state, closes it again. */
export async function nameFromEditor(page: Page, name: string): Promise<void> {
  await openHistory(page);
  await nameCurrentState(page, name);
  await closeHistory(page);
}

/** Selects a version item and waits until it is the current one and its comparison is shown. */
export async function selectVersion(item: Locator): Promise<void> {
  await item.click();
  await expect(item).toHaveAttribute('aria-current', 'true');
  await expect(item.page().locator('[data-slot="history-comparison"]')).toBeVisible();
}

/** Chooses what the selected version is compared with ("Compare with"). */
export async function compareWith(page: Page, option: string | RegExp): Promise<void> {
  await historyView(page).getByRole('combobox', { name: 'Compare with', exact: true }).click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

/** The sentence above the diff: "Changes from … to …". */
export const comparison = (view: Locator): Locator => view.locator('[data-slot="history-comparison"]');

/** A changed file's item in the file list. */
export const fileItem = (view: Locator, kind: 'added' | 'removed' | 'changed' | 'renamed', path: string): Locator =>
  view.getByRole('list', { name: 'Changed files', exact: true }).locator(`[data-slot="history-file"][data-kind="${kind}"][data-path="${path}"]`);

/** The diff of the selected file (the DiffView of @lib/editor). */
export const diff = (view: Locator): Locator => view.locator('[data-slot="diff-view"]');

/** Restores the selected version: the button, then the confirmation. Waits for the result. */
export async function restoreSelectedVersion(page: Page): Promise<Locator> {
  const view = historyView(page);
  await view.getByRole('button', { name: 'Restore this version', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Restore this version?', exact: true });
  await expect(confirm).toContainText('A copy of the current state is kept first');
  await confirm.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(confirm).toBeHidden();
  const result = view.locator('[data-slot="history-result"]');
  await expect(result).toHaveAttribute('data-kind', 'restored');
  return result;
}

/** Restores the selected file of the selected version. Waits for the result. */
export async function restoreSelectedFile(page: Page, path: string): Promise<Locator> {
  const view = historyView(page);
  await view.getByRole('button', { name: 'Restore this file', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: `Restore ${path}?`, exact: true });
  await expect(confirm).toContainText('The other files stay as they are.');
  await confirm.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(confirm).toBeHidden();
  const result = view.locator('[data-slot="history-result"]');
  await expect(result).toHaveAttribute('data-kind', 'file-restored');
  return result;
}

/** The ids and stored names of the listed versions, newest first. */
export async function listedVersions(view: Locator): Promise<string[]> {
  return versionItems(view).evaluateAll((items) => items.map((el) => `${el.getAttribute('data-version-id') ?? ''}|${el.getAttribute('data-label') ?? ''}`));
}
