import { expect, type Locator, type Page } from '@playwright/test';

export const historyView = (page: Page): Locator => page.getByRole('region', { name: 'History', exact: true });

export const historyButton = (page: Page): Locator =>
  page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'History', exact: true });

export async function openHistory(page: Page): Promise<Locator> {
  await historyButton(page).click();
  const view = historyView(page);
  await expect(view).toBeVisible();
  await expect(historyButton(page)).toHaveAttribute('aria-pressed', 'true');
  return view;
}

export async function closeHistory(page: Page): Promise<void> {
  await historyView(page).getByRole('button', { name: 'Back to the editor', exact: true }).click();
  await expect(historyView(page)).toHaveCount(0);
  await expect(historyButton(page)).toBeFocused();
}

export const versionItems = (view: Locator): Locator => view.locator('[data-slot="history-version"]');

export const namedItems = (view: Locator): Locator => view.locator('[data-slot="history-version"][data-label]');

export const versionNamed = (view: Locator, name: string): Locator => view.locator(`[data-slot="history-version"][data-label="${name}"]`);

export const versionWithId = (view: Locator, id: string): Locator => view.locator(`[data-slot="history-version"][data-version-id="${id}"]`);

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

export async function nameFromEditor(page: Page, name: string): Promise<void> {
  await openHistory(page);
  await nameCurrentState(page, name);
  await closeHistory(page);
}

export async function selectVersion(item: Locator): Promise<void> {
  await item.click();
  await expect(item).toHaveAttribute('aria-current', 'true');
  await expect(item.page().locator('[data-slot="history-comparison"]')).toBeVisible();
}

export async function compareWith(page: Page, option: string | RegExp): Promise<void> {
  await historyView(page).getByRole('combobox', { name: 'Compare with', exact: true }).click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

export const comparison = (view: Locator): Locator => view.locator('[data-slot="history-comparison"]');

export const fileItem = (view: Locator, kind: 'added' | 'removed' | 'changed' | 'renamed', path: string): Locator =>
  view.getByRole('list', { name: 'Changed files', exact: true }).locator(`[data-slot="history-file"][data-kind="${kind}"][data-path="${path}"]`);

export const diff = (view: Locator): Locator => view.locator('[data-slot="diff-view"]');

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

export async function listedVersions(view: Locator): Promise<string[]> {
  return versionItems(view).evaluateAll((items) => items.map((el) => `${el.getAttribute('data-version-id') ?? ''}|${el.getAttribute('data-label') ?? ''}`));
}
