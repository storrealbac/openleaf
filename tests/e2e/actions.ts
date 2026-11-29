// Shared steps of e2e 11 to 20: dropping files, the file tree's menus and dialogs,
// exporting the project. (helpers.ts holds the steps of e2e 1 to 10.)
import { expect, type Locator, type Page } from '@playwright/test';
import { bytesOf } from './helpers';
import { readZip } from './zip';

export interface DroppedFile {
  name: string;
  bytes: Uint8Array;
  type?: string;
}

/**
 * Drops files on `target` the way a browser does when files are dragged in from
 * the desktop: dragenter, dragover and drop, with the files in a DataTransfer.
 */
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

/** The file tree's navigation (rows) and its whole section (drop target, toolbar). */
export const tree = (page: Page): Locator => page.getByRole('navigation', { name: 'Project files' });
export const treeSection = (page: Page): Locator => page.locator('section[aria-labelledby="file-tree-heading"]');

/** A file's row button in the tree (its title is the path). */
export const fileRow = (page: Page, path: string): Locator => tree(page).locator(`button[title="${path}"]`);
/** A folder's row button in the tree. */
export const folderRow = (page: Page, path: string): Locator => tree(page).getByRole('button', { name: `Folder ${path}`, exact: true });

/** Opens the row menu of a file or folder and picks an action. */
export async function rowAction(page: Page, row: Locator, path: string, action: string): Promise<void> {
  await row.hover();
  await tree(page).getByRole('button', { name: `Actions for ${path}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

/** Creates a text file through the tree's "New file" dialog (it opens in the editor). */
export async function newFile(page: Page, path: string): Promise<void> {
  await treeSection(page).getByRole('button', { name: 'New file' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New file' });
  await dialog.getByLabel('File name').fill(path);
  await dialog.getByRole('button', { name: 'Create file' }).click();
  await expect(dialog).toBeHidden();
  // The new file's editor takes the focus once the dialog has closed.
  await expect(page.locator(`[data-editor-path="${path}"] .cm-content`)).toBeFocused();
}

/** Renames a file or folder through its row menu. */
export async function renamePath(page: Page, row: Locator, from: string, to: string): Promise<void> {
  await rowAction(page, row, from, 'Rename');
  const dialog = page.getByRole('dialog', { name: `Rename ${from}` });
  await dialog.getByLabel('New name').fill(to);
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await expect(dialog).toBeHidden();
}

/** The editor pane's tab of an open file. */
export const editorTab = (page: Page, path: string): Locator =>
  page.getByRole('group', { name: 'Source' }).locator(`button[title="${path}"]`);

/** The mounted editor of a file (hidden or not). */
export const editorOf = (page: Page, path: string): Locator => page.locator(`[data-editor-path="${path}"] .cm-content`);

/** Exports the project through the top bar and returns its files. */
export async function exportFiles(page: Page): Promise<Map<string, Buffer>> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export zip' }).click()]);
  return readZip(await bytesOf(download));
}

/** Collects uncaught page errors, to assert that none happened. */
export function pageErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  return errors;
}
