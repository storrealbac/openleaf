// Shared steps of e2e 120 to 128: the project dashboard (M4g). The list, its side
// list of lists and tags, the bar of actions on a selection, and the Drive
// simulator's sharing endpoints for a second account (no relays: nothing here opens
// a shared project live).
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { text } from './actions';
import type { Person } from './collab';
import { SIM, accountControl, projectRow, projectRows } from './drive';
import { writeZip } from './zip';

/** A document that compiles (e2e lesson: a document used in a spec must really compile). */
export const SMALL_MAIN = String.raw`\documentclass{article}
\begin{document}
A small project.
\end{document}
`;

/**
 * Adds a project named `name` through "Import zip" without leaving the list: the zip
 * holds a .DS_Store besides main.tex, so the import reports one skipped file and stays
 * on /projects (no workspace, no compile). Waits until the list shows the project.
 */
export async function importProject(page: Page, name: string, mainTex: string = SMALL_MAIN): Promise<void> {
  const zip = writeZip([
    { path: 'main.tex', bytes: text(mainTex) },
    { path: '.DS_Store', bytes: new Uint8Array([0, 0, 0, 1]) },
  ]);
  await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: zip });
  const report = page.getByRole('dialog');
  await expect(report).toBeVisible();
  // Escape: the dialog has two "Close" buttons (the corner one and the footer's).
  await page.keyboard.press('Escape');
  await expect(report).toBeHidden();
  await expect(projectRow(page, name)).toBeVisible();
}

/** The names in the table, top to bottom. */
export async function rowNames(page: Page): Promise<string[]> {
  return projectRows(page).locator('th[scope="row"] > div > :first-child').allTextContents();
}

/** The side list: the five lists and the tags. */
export const sideList = (page: Page): Locator => page.getByRole('navigation', { name: 'Project lists', exact: true });

/** One of the five lists in the side list (its accessible name also holds its count, so it is found by data-list). */
export const listEntry = (page: Page, list: 'all' | 'owned' | 'shared' | 'archived' | 'trashed'): Locator => sideList(page).locator(`button[data-list="${list}"]`);

/** A tag's entry in the side list: its name, then its count. */
export const tagEntry = (page: Page, name: string): Locator => sideList(page).getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}\\s*\\d+$`) });

/** The heading of the list shown (the table is named by it). */
export const listHeading = (page: Page): Locator => page.locator('[data-slot="project-list"] section > div > h2');

/** The bar of actions on the selected projects. */
export const selectionBar = (page: Page): Locator => page.getByRole('group', { name: 'Actions on the selected projects', exact: true });

/** Ticks the checkbox of each named row. */
export async function selectRows(page: Page, names: readonly string[]): Promise<void> {
  for (const name of names) await page.getByRole('checkbox', { name: `Select ${name}`, exact: true }).check();
}

/** Opens a row's menu ("Actions for <name>") and chooses `item`. */
export async function projectAction(page: Page, name: string, item: string): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** "New tag" in the side list: names the tag and creates it (the colour left as offered). */
export async function createTag(page: Page, name: string): Promise<void> {
  await sideList(page).getByRole('button', { name: 'New tag', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New tag', exact: true });
  await dialog.getByLabel('Tag name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Create tag', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(tagEntry(page, name)).toBeVisible();
}

/** Shares a Drive file with `person` in Drive and approves the app for it on their side (as the Picker would). */
export async function shareInDrive(request: APIRequestContext, fileId: string, person: Person, role: 'writer' | 'reader' = 'writer'): Promise<void> {
  const shared = await request.post(`${SIM}/__sim/files/${encodeURIComponent(fileId)}/share`, { data: { email: person.email, role } });
  expect(shared.ok()).toBe(true);
  const approved = await request.post(`${SIM}/__sim/files/${encodeURIComponent(fileId)}/approve`, { data: { email: person.email } });
  expect(approved.ok()).toBe(true);
}

/** Ownership of a Drive file moves to `person` (the old owner keeps editing). */
export async function giveTo(request: APIRequestContext, fileId: string, person: Person): Promise<void> {
  const res = await request.post(`${SIM}/__sim/files/${encodeURIComponent(fileId)}/owner`, { data: { email: person.email } });
  expect(res.ok()).toBe(true);
}

/** Forgets the simulator's request log, so a later read holds only what came after. */
export async function clearSimRequests(request: APIRequestContext): Promise<void> {
  const res = await request.post(`${SIM}/__sim/requests/clear`);
  expect(res.ok()).toBe(true);
}

/** A new browser context, empty storage, signed in to the Drive simulator as `person` from its projects page. Close it in a finally. */
export async function asPerson(browser: Browser, testInfo: TestInfo, person: Person): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 1280, height: 720 } });
  await context.addInitScript(
    ({ sim, account }) => {
      window.__driveSimulator = sim;
      window.__driveAccount = account;
    },
    { sim: SIM, account: { email: person.email, name: person.name, tokenPrefix: person.tokenPrefix } },
  );
  const page = await context.newPage();
  await page.goto('/projects');
  await page.getByRole('banner').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-in');
  await expect(accountControl(page)).toContainText(person.email);
  return { context, page };
}

/**
 * Moves the focus with Tab (or Shift+Tab) until `target` has it, as a keyboard user
 * would; fails after `max` presses.
 */
export async function tabTo(page: Page, target: Locator, options: { back?: boolean; max?: number } = {}): Promise<void> {
  const handle = await target.elementHandle();
  if (!handle) throw new Error('tabTo: no such element');
  for (let i = 0; i < (options.max ?? 40); i++) {
    if (await handle.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(options.back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error('tabTo: the element never got the focus');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
