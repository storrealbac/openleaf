// Shared steps of e2e 90 to 96: the app against the Zotero simulator.
//
// The simulator runs as a Playwright web server (playwright.config.ts) on 5207. A page
// uses it when `window.__zoteroSimulator` is set before the app loads (useZotero below):
// the real Zotero adapter (@lib/refs-zotero) then talks to it instead of
// https://api.zotero.org. Like the Drive switch, it exists only in a build made with
// VITE_E2E_HOOKS=1 (apps/web/app/composition/references.ts) and accepts only a
// loopback origin.
//
// The keys below are the simulator's own fixture keys (GET /__sim/fixture), not
// anybody's Zotero key.
import { expect, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';

export const ZOTERO_SIM = `http://localhost:${Number(process.env['ZOTERO_SIM_PORT'] ?? 5207)}`;

/** A fetch of 2,500 entries and a compile of what it brings: generous, but bounded. */
export const ZOTERO_TIMEOUT = 60_000;

/** The IndexedDB database the adapter keeps a remembered key in (KEY_DB in libs/refs-zotero/src/key-store.ts). */
export const ZOTERO_KEY_DB = 'zotero-key';

declare global {
  interface Window {
    __zoteroSimulator?: string;
  }
}

/** What GET /__sim/fixture returns (SIM_FIXTURE in libs/refs-zotero/testing/simulator.ts). */
export interface ZoteroFixture {
  users: Record<'ada' | 'charles', { userId: number; username: string; displayName: string }>;
  groups: Record<'engine' | 'babbage' | 'lab', { id: number; name: string }>;
  keys: Record<'good' | 'someGroups' | 'noGroups' | 'groupsOnly' | 'charles' | 'wrong', string>;
  collections: Record<'thesis' | 'chapter2' | 'reading' | 'plans', string>;
}

/** One API request as the simulator saw it (GET /__sim/requests). */
export interface ZoteroRequest {
  method: string;
  path: string;
  query: string;
  /** The Zotero-API-Key header, or null. */
  key: string | null;
  ifModifiedSinceVersion: string | null;
  status: number;
  dropped: boolean;
}

/** Every page of this context uses the Zotero simulator. Call before the first navigation. */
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

/** Back to the fixture, with no request logged and no wait, failure or delay pending: the tests share one simulator. */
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

/** `users/<id>` of Ada's own library, as the control endpoints name it. */
export const adaLibrary = (f: ZoteroFixture): string => `users/${f.users.ada.userId}`;

/** Adds an item to a library; resolves its Zotero key. */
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

/** Every API answer waits this long (0: none). */
export async function zoteroDelay(request: APIRequestContext, ms: number): Promise<void> {
  await post(request, '/__sim/delay', { ms });
}

// ---------------------------------------------------------------- the screens

/** The "New file from Zotero" dialog. */
export const newFileDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'New file from Zotero' });

/** The file tree of the workspace. */
export const fileTree = (page: Page): Locator => page.getByRole('navigation', { name: 'Project files' });

/** A file's row button in the tree (its name, then its marks). */
export const treeFile = (page: Page, path: string): Locator =>
  fileTree(page).getByRole('button', { name: new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`) });

/** The bar above a linked file's editor. */
export const linkedBar = (page: Page): Locator => page.getByRole('region', { name: 'Linked to Zotero', exact: true });

/** Opens "New file from Zotero" from the file tree's header. */
export async function openNewFromZotero(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New file from Zotero', exact: true }).click();
  const dialog = newFileDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Pastes a key into a dialog's key form and presses Connect. */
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

/** Picks an option of one of the dialog's selects (the list opens in a portal outside the dialog). */
export async function choose(page: Page, dialog: Locator, select: 'Library' | 'Collection' | 'Format', option: string): Promise<void> {
  await dialog.getByRole('combobox', { name: select, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: select, exact: true })).toContainText(option);
}

/**
 * From the open workspace: links `collection` of Ada's library to references.bib
 * (connecting with `key` first when this page has no key), checks the result says
 * `entries` entries, and opens the file under its bar.
 */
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

/** The visible editor's text, line by line. */
export async function visibleText(page: Page): Promise<string> {
  // Another person's caret is drawn inside the line with their name: it is not the file's text.
  return page.locator('[data-editor-path]:not([hidden]) .cm-content').evaluate((el) =>
    [...el.querySelectorAll('.cm-line')]
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        for (const extra of copy.querySelectorAll('.cm-remoteCaret, .cm-review-deletion')) extra.remove();
        return copy.textContent ?? '';
      })
      .join('\n'),
  );
}

/** Everything this origin keeps in IndexedDB's key database, localStorage and sessionStorage, as text. */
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
