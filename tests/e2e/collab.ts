import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { SIM, SYNC_TIMEOUT, accountControl, openProject, projectInDrive, saveStatus, type SimFile } from './drive';
import { expectOutcome } from './helpers';
import type { Relays } from './relays';

export interface Person {
  email: string;
  name: string;
  tokenPrefix: string;
}

export const ADA: Person = { email: 'ada@example.test', name: 'Ada Lovelace', tokenPrefix: 'ada-token-' };
export const BOB: Person = { email: 'bob@example.test', name: 'Bob Babbage', tokenPrefix: 'bob-token-' };
export const CY: Person = { email: 'cy@example.test', name: 'Cy Young', tokenPrefix: 'cy-token-' };

export const LIVE_TIMEOUT = 2_000;
export const ROOM_TIMEOUT = 45_000;

export interface Browsing {
  person: Person;
  context: BrowserContext;
  page: Page;
}

export function e2eOrigin(testInfo: TestInfo): string {
  const base = testInfo.project.use.baseURL;
  if (!base) throw new Error('no baseURL in the Playwright config');
  return new URL(base).origin;
}

export async function browse(browser: Browser, testInfo: TestInfo, person: Person, relays: Relays): Promise<Browsing> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 1280, height: 720 } });
  await context.addInitScript(
    ({ sim, account, urls }) => {
      window.__driveSimulator = sim;
      window.__driveAccount = account;
      window.__collabRelays = urls;
    },
    { sim: SIM, account: { email: person.email, name: person.name, tokenPrefix: person.tokenPrefix }, urls: [...relays.urls] },
  );
  const page = await context.newPage();
  return { person, context, page };
}

export async function closeAll(...people: readonly (Browsing | null | undefined)[]): Promise<void> {
  for (const p of people) await p?.context.close().catch(() => {});
}

export async function expectSignedInAs(page: Page, person: Person): Promise<void> {
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-in');
  await expect(accountControl(page)).toContainText(person.email);
}

export const collabState = (page: Page): Locator => page.locator('[data-slot="collab-state"]');

export const peoplePresent = (page: Page): Locator => page.locator('[data-slot="people-present"]');

export async function expectLive(page: Page, people: number, editors: number): Promise<void> {
  await expect(collabState(page)).toHaveAttribute('data-status', 'live', { timeout: ROOM_TIMEOUT });
  await expect(collabState(page)).toHaveAttribute('data-people', String(people), { timeout: ROOM_TIMEOUT });
  if (people > 1) await expect(peoplePresent(page)).toHaveAttribute('data-editors', String(editors), { timeout: ROOM_TIMEOUT });
}

export const shareDialog = (page: Page): Locator => page.getByRole('dialog', { name: /^Share / });

export async function openShareDialog(page: Page): Promise<Locator> {
  await page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = shareDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

export const shareRow = (dialog: Locator, email: string): Locator => dialog.locator(`[data-slot="share-person"][data-email="${email}"]`);

export async function invite(page: Page, email: string, role: 'editor' | 'viewer'): Promise<void> {
  const dialog = await openShareDialog(page);
  await expect(dialog).toHaveAttribute('data-stage', 'ready');
  await dialog.getByLabel('Invite by email').fill(email);
  if (role === 'viewer') {
    await dialog.getByRole('combobox', { name: 'Access of the invited person' }).click();
    await page.getByRole('option', { name: 'Can view', exact: true }).click();
  }
  await dialog.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(shareRow(dialog, email)).toBeVisible({ timeout: SYNC_TIMEOUT });
  await expect(shareRow(dialog, email)).toHaveAttribute('data-role', role);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

export async function adaOpensSharedProject(ada: Browsing, request: APIRequestContext, name: string, mainTex: string): Promise<SimFile> {
  const file = await projectInDrive(ada.page, request, name, mainTex);
  await openProject(ada.page, name);
  await expect(saveStatus(ada.page)).toHaveAttribute('data-sync', 'synced', { timeout: SYNC_TIMEOUT });
  return file;
}

export async function joinFromLink(p: Browsing, fileId: string): Promise<void> {
  const { page } = p;
  await page.goto(`/join#${fileId}`);
  const main = page.getByRole('main');
  await expect(main).toHaveAttribute('data-status', 'signed-out');
  await main.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expectSignedInAs(page, p.person);
  await expect(main).toHaveAttribute('data-status', 'needs-approval', { timeout: SYNC_TIMEOUT });
  await main.getByRole('button', { name: 'Choose the file in Google Drive', exact: true }).click();
  await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
  await expectOutcome(page, 'ok');
}

export async function shareAndJoin(ada: Browsing, other: Browsing, file: SimFile, role: 'editor' | 'viewer'): Promise<void> {
  await invite(ada.page, other.person.email, role);
  await expect(collabState(ada.page)).toHaveAttribute('data-status', 'live', { timeout: ROOM_TIMEOUT });
  await joinFromLink(other, file.id);
  await expectLive(ada.page, 2, role === 'editor' ? 1 : 0);
  await expectLive(other.page, 2, 1);
}

export async function cursorAtEndOf(page: Page, text: string): Promise<void> {
  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text }).click();
  await page.keyboard.press('End');
}

export function countContentUploads(page: Page): { count(): number; reset(): void } {
  let n = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === new URL(SIM).origin && req.method() === 'PATCH' && /^\/upload\/drive\/v3\/files\/[^/]+$/.test(url.pathname)) n++;
  });
  return { count: () => n, reset: () => (n = 0) };
}
