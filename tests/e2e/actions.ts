import { expect, type Locator, type Page } from '@playwright/test';
import { bytesOf } from './helpers';
import { readZip } from './zip';

export interface DroppedFile {
  name: string;
  bytes: Uint8Array;
  type?: string;
}

export async function dropFiles(target: Locator, files: readonly DroppedFile[]): Promise<void> {
  const payload = files.map((f) => ({ name: f.name, type: f.type ?? '', bytes: [...f.bytes] }));
  const dataTransfer = await target.page().evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    return dt;
  }, payload);
  await target.dispatchEvent('dragenter', { dataTransfer });
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
}

export const text = (s: string): Uint8Array => new TextEncoder().encode(s);

export const tree = (page: Page): Locator => page.getByRole('navigation', { name: 'Project files' });
export const treeSection = (page: Page): Locator => page.locator('section[aria-labelledby="file-tree-heading"]');

export const fileRow = (page: Page, path: string): Locator => tree(page).locator(`button[title="${path}"]`);
export const folderRow = (page: Page, path: string): Locator => tree(page).getByRole('button', { name: `Folder ${path}`, exact: true });

export async function rowAction(page: Page, row: Locator, path: string, action: string): Promise<void> {
  await row.hover();
  await tree(page).getByRole('button', { name: `Actions for ${path}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

export async function newFile(page: Page, path: string): Promise<void> {
  await treeSection(page).getByRole('button', { name: 'New file' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New file' });
  await dialog.getByLabel('File name').fill(path);
  await dialog.getByRole('button', { name: 'Create file' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(`[data-editor-path="${path}"] .cm-content`)).toBeFocused();
}

export async function renamePath(page: Page, row: Locator, from: string, to: string): Promise<void> {
  await rowAction(page, row, from, 'Rename');
  const dialog = page.getByRole('dialog', { name: `Rename ${from}` });
  await dialog.getByLabel('New name').fill(to);
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await expect(dialog).toBeHidden();
}

export const editorTab = (page: Page, path: string): Locator =>
  page.getByRole('group', { name: 'Source' }).locator(`button[title="${path}"]`);

export const editorOf = (page: Page, path: string): Locator => page.locator(`[data-editor-path="${path}"] .cm-content`);

export async function exportFiles(page: Page): Promise<Map<string, Buffer>> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export zip' }).click()]);
  return readZip(await bytesOf(download));
}

export function pageErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  return errors;
}
