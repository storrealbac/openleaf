import { expect, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';

export const ZOTERO_SIM = `http://localhost:${Number(process.env['ZOTERO_SIM_PORT'] ?? 5207)}`;

export const ZOTERO_TIMEOUT = 60_000;

export const ZOTERO_KEY_DB = 'zotero-key';

declare global {
  interface Window {
    __zoteroSimulator?: string;
  }
}

export interface ZoteroFixture {
  users: Record<'ada' | 'charles', { userId: number; username: string; displayName: string }>;
  groups: Record<'engine' | 'babbage' | 'lab', { id: number; name: string }>;
  keys: Record<'good' | 'someGroups' | 'noGroups' | 'groupsOnly' | 'charles' | 'wrong', string>;
  collections: Record<'thesis' | 'chapter2' | 'reading' | 'plans', string>;
}

export interface ZoteroRequest {
  method: string;
  path: string;
  query: string;
  key: string | null;
  ifModifiedSinceVersion: string | null;
  status: number;
  dropped: boolean;
}

export async function useZotero(context: BrowserContext): Promise<void> {
  await context.addInitScript((origin) => {
    window.__zoteroSimulator = origin;
  }, ZOTERO_SIM);
}

async function post(request: APIRequestContext, path: string, data: unknown = {}): Promise<unknown> {
  const res = await request.post(`${ZOTERO_SIM}${path}`, { data });
  expect(res.ok(), `POST ${path}`).toBe(true);
  return res.json();
}

export async function zoteroReset(request: APIRequestContext, opts: { userItems?: number } = {}): Promise<void> {
  await post(request, '/__sim/reset', opts);
}

export async function zoteroFixture(request: APIRequestContext): Promise<ZoteroFixture> {
  const res = await request.get(`${ZOTERO_SIM}/__sim/fixture`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as ZoteroFixture;
}

export async function zoteroRequests(request: APIRequestContext): Promise<ZoteroRequest[]> {
  const res = await request.get(`${ZOTERO_SIM}/__sim/requests`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as ZoteroRequest[];
}

export async function zoteroClearRequests(request: APIRequestContext): Promise<void> {
  await post(request, '/__sim/requests/clear');
}

export const adaLibrary = (f: ZoteroFixture): string => `users/${f.users.ada.userId}`;

export async function zoteroAddItem(
  request: APIRequestContext,
  lib: string,
  item: { itemType?: string; title: string; creators: { firstName?: string; lastName: string }[]; date: string; citationKey?: string; collections?: string[] },
): Promise<string> {
  const { key } = (await post(request, `/__sim/${lib}/items`, item)) as { key: string };
  return key;
}

export async function zoteroUpdateItem(request: APIRequestContext, lib: string, key: string, patch: Record<string, unknown>): Promise<void> {
  await post(request, `/__sim/${lib}/items/${key}/update`, patch);
}

export async function zoteroDeleteCollection(request: APIRequestContext, lib: string, key: string): Promise<void> {
  await post(request, `/__sim/${lib}/collections/${key}/delete`);
}

export async function zoteroDelay(request: APIRequestContext, ms: number): Promise<void> {
  await post(request, '/__sim/delay', { ms });
}

export const newFileDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'New file from Zotero' });

export const fileTree = (page: Page): Locator => page.getByRole('navigation', { name: 'Project files' });

export const treeFile = (page: Page, path: string): Locator =>
  fileTree(page).getByRole('button', { name: new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`) });

export const linkedBar = (page: Page): Locator => page.getByRole('region', { name: 'Linked to Zotero', exact: true });

export async function openNewFromZotero(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New file from Zotero', exact: true }).click();
  const dialog = newFileDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function submitKey(dialog: Locator, key: string, opts: { remember?: boolean } = {}): Promise<void> {
  const field = dialog.getByLabel('Zotero API key', { exact: true });
  await field.fill(key);
  if (opts.remember) {
    const remember = dialog.getByRole('switch', { name: 'Remember on this device' });
    await remember.click();
    await expect(remember).toHaveAttribute('aria-checked', 'true');
  }
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
}

export async function choose(page: Page, dialog: Locator, select: 'Library' | 'Collection' | 'Format', option: string): Promise<void> {
  await dialog.getByRole('combobox', { name: select, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: select, exact: true })).toContainText(option);
}

export async function linkCollection(page: Page, opts: { key: string; collection: string; entries: number; remember?: boolean }): Promise<void> {
  const dialog = await openNewFromZotero(page);
  if ((await dialog.getAttribute('data-stage')) === 'connect') {
    await submitKey(dialog, opts.key, { remember: opts.remember ?? false });
  }
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await expect(dialog.getByRole('combobox', { name: 'Library', exact: true })).toContainText('My library');
  await choose(page, dialog, 'Collection', opts.collection);
  await dialog.getByRole('button', { name: 'Fetch references', exact: true }).click();
  await expect(dialog).toHaveAttribute('data-stage', 'done', { timeout: ZOTERO_TIMEOUT });
  await expect(dialog.locator('[data-slot="zotero-done"]')).toHaveAttribute('data-entries', String(opts.entries));
  await dialog.getByRole('button', { name: 'Open references.bib', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(linkedBar(page)).toBeVisible();
  await expect(linkedBar(page)).toHaveAttribute('data-path', 'references.bib');
}

export async function storedText(page: Page): Promise<string> {
  return page.evaluate(async (dbName) => {
    const parts: string[] = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    const known = (await indexedDB.databases()).some((d) => d.name === dbName);
    if (known) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('open failed'));
      });
      for (const store of [...db.objectStoreNames]) {
        const all = await new Promise<unknown[]>((resolve, reject) => {
          const req = db.transaction(store, 'readonly').objectStore(store).getAll();
          req.onsuccess = () => resolve(req.result as unknown[]);
          req.onerror = () => reject(req.error ?? new Error('read failed'));
        });
        parts.push(JSON.stringify(all));
      }
      db.close();
    }
    return parts.join('\n');
  }, ZOTERO_KEY_DB);
}
